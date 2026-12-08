// Web Push natif Node.js (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) sans dépendance externe.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { encryptSecret, decryptSecret } from './crypto.js';
import { getSetting, setSetting } from './settings.js';

const fmtParisDate = (iso) => new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris', weekday: 'short', day: 'numeric', month: 'short',
}).format(new Date(iso));

const fmtParisTime = (iso) => new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(iso)).replace(':', 'h');

const VAPID_SETTING_KEY = 'vapid';
const DEFAULT_SUBJECT = 'mailto:contact@cazalia.fr';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (str) => Buffer.from(String(str), 'base64url');

let cachedVapid = null;

function generateVapidKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwkPub = publicKey.export({ format: 'jwk' });
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    fromB64u(jwkPub.x),
    fromB64u(jwkPub.y),
  ]);
  const pemPriv = privateKey.export({ format: 'pem', type: 'pkcs8' });
  return {
    publicKey: b64u(rawPub),
    privateKeyPem: pemPriv,
    subject: process.env.VAPID_SUBJECT || DEFAULT_SUBJECT,
  };
}

/**
 * Retourne (ou génère et persiste de manière chiffrée) la paire de clés VAPID.
 */
export function getVapidConfig() {
  if (cachedVapid) return cachedVapid;

  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    cachedVapid = {
      publicKey: process.env.VAPID_PUBLIC_KEY.trim(),
      privateKeyPem: process.env.VAPID_PRIVATE_KEY.replace(/\\n/g, '\n').trim(),
      subject: process.env.VAPID_SUBJECT || DEFAULT_SUBJECT,
    };
    return cachedVapid;
  }

  const parsed = getSetting(VAPID_SETTING_KEY, null);
  if (parsed && typeof parsed === 'object') {
    try {
      const priv = decryptSecret(parsed.privateKeyEnc || '');
      if (parsed.publicKey && priv) {
        cachedVapid = {
          publicKey: parsed.publicKey,
          privateKeyPem: priv,
          subject: process.env.VAPID_SUBJECT || parsed.subject || DEFAULT_SUBJECT,
        };
        return cachedVapid;
      }
    } catch { /* régénère si illisible */ }
  }

  const fresh = generateVapidKeyPair();
  setSetting(VAPID_SETTING_KEY, {
    publicKey: fresh.publicKey,
    privateKeyEnc: encryptSecret(fresh.privateKeyPem),
    subject: fresh.subject,
  });

  cachedVapid = fresh;
  return cachedVapid;
}

export function getPublicVapidKey() {
  return getVapidConfig().publicKey;
}

/**
 * Construit l'en-tête `Authorization: vapid t=..., k=...` (RFC 8292).
 */
export function buildVapidAuthHeader(endpoint, vapid = getVapidConfig()) {
  const origin = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({
    aud: origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: vapid.subject || DEFAULT_SUBJECT,
  }));
  const signingInput = `${header}.${payload}`;
  const keyObj = crypto.createPrivateKey(vapid.privateKeyPem);
  const sig = crypto.sign('sha256', Buffer.from(signingInput), {
    key: keyObj,
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${signingInput}.${b64u(sig)}, k=${vapid.publicKey}`;
}

/**
 * Chiffre une charge utile JSON selon RFC 8291 (`aes128gcm`).
 */
export function encryptWebPushPayload(payload, p256dhB64, authB64) {
  const uaPublic = fromB64u(p256dhB64);
  const authSecret = fromB64u(authB64);
  if (uaPublic.length !== 65 || authSecret.length !== 16) {
    throw new Error('INVALID_SUBSCRIPTION_KEYS');
  }

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);

  const salt = crypto.randomBytes(16);
  const ikmInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, ikmInfo, 32));

  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const padded = Buffer.concat([data, Buffer.from([2])]);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, encrypted]);
}

const upsertSubStmt = db.prepare(`
  INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at)
  VALUES (?, ?, ?, ?, ?, datetime('now'))
  ON CONFLICT(endpoint) DO UPDATE SET
    user_id = excluded.user_id,
    p256dh = excluded.p256dh,
    auth = excluded.auth,
    user_agent = excluded.user_agent
`);

export function savePushSubscription({ userId, subscription, userAgent = '' }) {
  const endpoint = String(subscription?.endpoint || '').trim();
  const p256dh = String(subscription?.keys?.p256dh || '').trim();
  const auth = String(subscription?.keys?.auth || '').trim();
  if (!endpoint || !p256dh || !auth) throw new Error('INVALID_SUBSCRIPTION');
  new URL(endpoint);
  upsertSubStmt.run(userId, endpoint, p256dh, auth, String(userAgent || '').slice(0, 255));
}

export function removePushSubscription({ endpoint, userId }) {
  if (endpoint) {
    db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?`).run(endpoint, userId);
  } else {
    db.prepare(`DELETE FROM push_subscriptions WHERE user_id = ?`).run(userId);
  }
}

export function getPushStatus(userId) {
  const rows = db.prepare(
    `SELECT id, endpoint, user_agent, created_at, last_used_at FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC`
  ).all(userId);
  return {
    subscribed: rows.length > 0,
    count: rows.length,
    publicKey: getPublicVapidKey(),
    devices: rows.map((r) => ({
      id: r.id,
      user_agent: r.user_agent || '',
      created_at: r.created_at,
      last_used_at: r.last_used_at,
    })),
  };
}

export async function sendWebPush(sub, payloadObj) {
  const body = encryptWebPushPayload(JSON.stringify(payloadObj), sub.p256dh, sub.auth);
  const authHeader = buildVapidAuthHeader(sub.endpoint);

  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: '86400',
      Urgency: 'high',
    },
    body,
  });

  if (res.status === 404 || res.status === 410) {
    db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).run(sub.endpoint);
    return { ok: false, expired: true, status: res.status };
  }
  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  db.prepare(`UPDATE push_subscriptions SET last_used_at = datetime('now') WHERE endpoint = ?`).run(sub.endpoint);
  return { ok: true, status: res.status };
}

export async function sendPushToAdmins(payloadObj, { userId = null } = {}) {
  const subs = userId
    ? db.prepare(`SELECT * FROM push_subscriptions WHERE user_id = ?`).all(userId)
    : db.prepare(
        `SELECT ps.* FROM push_subscriptions ps
         JOIN users u ON u.id = ps.user_id
         WHERE u.role = 'admin'`
      ).all();

  if (!subs.length) return { sent: 0, total: 0 };
  const results = await Promise.allSettled(subs.map((s) => sendWebPush(s, payloadObj)));
  const sent = results.filter((r) => r.status === 'fulfilled' && r.value?.ok).length;
  return { sent, total: subs.length };
}

const getResPushStmt = db.prepare(
  `SELECT r.id, r.ref, r.start_at, r.end_at, r.seats, s.name AS space_name, u.display_name AS member_name
     FROM reservations r
     JOIN spaces s ON s.id = r.space_id
     JOIN users u ON u.id = r.user_id
    WHERE r.id = ?`
);

export async function notifyAdminsNewBookingPush(reservationId) {
  const r = getResPushStmt.get(reservationId);
  if (!r) return { sent: 0, total: 0 };

  const isToday = fmtParisDate(r.start_at) === fmtParisDate(new Date().toISOString());
  const title = isToday ? 'Cazalia · Dernière minute' : 'Cazalia · Nouvelle réservation';
  const slot = isToday
    ? `Aujourd'hui ${fmtParisTime(r.start_at)} – ${fmtParisTime(r.end_at)}`
    : `${fmtParisDate(r.start_at)} ${fmtParisTime(r.start_at)} – ${fmtParisTime(r.end_at)}`;
  const body = `${slot} — ${r.member_name} (${r.space_name})`;

  return sendPushToAdmins({
    title,
    body,
    tag: `cazalia-booking-${r.id}`,
    url: '/admin/planning',
    renotify: true,
  });
}
