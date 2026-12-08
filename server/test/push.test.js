import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-push-')), 'test.db');
process.env.DB_PATH = TMP_DB;
process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SCRYPT_N = '16384';

const {
  getPublicVapidKey,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  savePushSubscription,
  getPushStatus,
  removePushSubscription,
  notifyAdminsNewBookingPush,
} = await import('../src/lib/push.js');
const { db } = await import('../src/db.js');

test.after(() => { fs.rmSync(path.dirname(TMP_DB), { recursive: true, force: true }); });

function makeFakeSubscriptionKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

test('getPublicVapidKey génère et persiste une paire VAPID valide', () => {
  const k1 = getPublicVapidKey();
  const k2 = getPublicVapidKey();
  assert.equal(k1, k2);
  assert.equal(Buffer.from(k1, 'base64url').length, 65);
  const auth = buildVapidAuthHeader('https://fcm.googleapis.com/fcm/send/abc');
  assert.match(auth, /^vapid t=.+, k=.+$/);
});

test('encryptWebPushPayload chiffre en aes128gcm (RFC 8291)', () => {
  const keys = makeFakeSubscriptionKeys();
  const buf = encryptWebPushPayload(JSON.stringify({ title: 'Test', body: 'Hello' }), keys.p256dh, keys.auth);
  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.length > 86);
  assert.equal(buf.readUInt32BE(16), 4096);
  assert.equal(buf.readUInt8(20), 65);
});

test('notifyAdminsNewBookingPush envoie aux admins et purge les endpoints expirés (410)', async () => {
  const admin = db.prepare(
    `INSERT INTO users (email, display_name, password_hash, role, email_verified)
     VALUES ('admin.push@cazalia.fr', 'Lucie', 'x:y', 'admin', 1)`
  ).run();
  const member = db.prepare(
    `INSERT INTO users (email, display_name, password_hash, role, email_verified)
     VALUES ('client.push@example.com', 'Camille Laurent', 'x:y', 'member', 1)`
  ).run();
  const space = db.prepare(
    `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, price_per_hour_cents, active)
     VALUES ('Salle Verrière', 'room', 'MEETING_ROOM', 1, 6, 1, 0, 2500, 1)`
  ).run();

  const keys = makeFakeSubscriptionKeys();
  savePushSubscription({
    userId: Number(admin.lastInsertRowid),
    subscription: { endpoint: 'https://push.example.test/sub/1', keys },
    userAgent: 'iPhone',
  });
  assert.equal(getPushStatus(Number(admin.lastInsertRowid)).subscribed, true);

  const now = new Date();
  const start = new Date(now.getTime() + 2 * 3600_000).toISOString();
  const end = new Date(now.getTime() + 4 * 3600_000).toISOString();
  const res = db.prepare(
    `INSERT INTO reservations (user_id, space_id, start_at, end_at, status, seats, price_cents, payment_status, ref)
     VALUES (?, ?, ?, ?, 'confirmed', 1, 5000, 'paid', 'CAZ-2026-99999')`
  ).run(member.lastInsertRowid, space.lastInsertRowid, start, end);

  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 201 };
  };

  try {
    const out = await notifyAdminsNewBookingPush(Number(res.lastInsertRowid));
    assert.equal(out.sent, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://push.example.test/sub/1');
    assert.equal(calls[0].opts.headers['Content-Encoding'], 'aes128gcm');
    assert.match(calls[0].opts.headers.Authorization, /^vapid t=/);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Test 410 Gone pruning
  globalThis.fetch = async () => ({ ok: false, status: 410 });
  try {
    const out2 = await notifyAdminsNewBookingPush(Number(res.lastInsertRowid));
    assert.equal(out2.sent, 0);
    assert.equal(getPushStatus(Number(admin.lastInsertRowid)).subscribed, false);
  } finally {
    globalThis.fetch = origFetch;
  }

  removePushSubscription({ userId: Number(admin.lastInsertRowid) });
});
