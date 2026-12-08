// Suite de tests de résilience pour les codes d'accès (UniFi Network Wi-Fi,
// UniFi Access PIN porte), le rattrapage (codeRecovery.js) et les routes admin.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import express from 'express';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-unifi-resilience-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SCRYPT_N = '16384';

// Génération d'un certificat auto-signé temporaire pour les deux serveurs HTTPS locaux.
const KEY_PATH = path.join(TMP_DIR, 'key.pem');
const CERT_PATH = path.join(TMP_DIR, 'cert.pem');
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
  '-keyout', KEY_PATH,
  '-out', CERT_PATH,
  '-days', '1',
  '-subj', '/CN=127.0.0.1',
]);
const TLS_OPTS = {
  key: fs.readFileSync(KEY_PATH),
  cert: fs.readFileSync(CERT_PATH),
};

// Mock léger de stripe si absent de node_modules.
try {
  await import('stripe');
} catch {
  const { register } = await import('node:module');
  const hooks = `export async function resolve(spec, ctx, next) {
    if (spec === 'stripe') return { url: 'data:text/javascript,export default class Stripe {}', shortCircuit: true };
    return next(spec, ctx);
  }`;
  register(`data:text/javascript,${encodeURIComponent(hooks)}`);
}

// ── Serveurs HTTPS mock programmables (UniFi Network & UniFi Access) ──────────
let unifiHandler = async () => ({ status: 200, body: {} });
let accessHandler = async () => ({ status: 200, body: { code: 'SUCCESS', data: {} } });

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (!raw) return resolve(null);
      try { resolve(JSON.parse(raw)); } catch { resolve(raw); }
    });
  });
}

const unifiServer = https.createServer(TLS_OPTS, async (req, res) => {
  const body = await readJsonBody(req);
  const url = new URL(req.url, 'https://127.0.0.1');
  const out = await unifiHandler({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body });
  const headers = { 'content-type': 'application/json', ...(out.headers || {}) };
  res.writeHead(out.status || 200, headers);
  res.end(out.body !== undefined ? JSON.stringify(out.body) : '');
});

const accessServer = https.createServer(TLS_OPTS, async (req, res) => {
  const body = await readJsonBody(req);
  const url = new URL(req.url, 'https://127.0.0.1');
  const out = await accessHandler({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body });
  const headers = { 'content-type': 'application/json', ...(out.headers || {}) };
  res.writeHead(out.status || 200, headers);
  res.end(out.body !== undefined ? JSON.stringify(out.body) : '');
});

await new Promise((resolve) => unifiServer.listen(0, '127.0.0.1', resolve));
await new Promise((resolve) => accessServer.listen(0, '127.0.0.1', resolve));

const unifiPort = unifiServer.address().port;
const accessPort = accessServer.address().port;

// Configuration des variables d'environnement AVANT d'importer config.js / unifi.js / unifiAccess.js.
process.env.UNIFI_HOST = '127.0.0.1';
process.env.UNIFI_PORT = String(unifiPort);
process.env.UNIFI_INSECURE_TLS = '1';
process.env.UNIFI_API_KEY = 'test-key';
process.env.UNIFI_RETRY_DELAY_MS = '10';

process.env.UNIFI_ACCESS_HOST = '127.0.0.1';
process.env.UNIFI_ACCESS_PORT = String(accessPort);
process.env.UNIFI_ACCESS_TOKEN = 'test-token';
process.env.UNIFI_ACCESS_DOOR = 'door-1';
process.env.UNIFI_ACCESS_INSECURE_TLS = '1';
process.env.UNIFI_ACCESS_RETRY_DELAY_MS = '10';

const { db } = await import('../src/db.js');
const { ensureVoucherForReservation } = await import('../src/lib/unifi.js');
const { ensureAccessPinForReservation } = await import('../src/lib/unifiAccess.js');
const { listReservationsMissingCodes, recoverMissingCodes } = await import('../src/lib/codeRecovery.js');
const { renderTemplate, reservationVars } = await import('../src/lib/mailer.js');
const { adminRouter } = await import('../src/routes/admin.js');

// ── Données de base : admin, membre, espace PRIVATE_OFFICE ────────────────────
const adminId = Number(
  db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES ('admin@test.local', 'Admin Test', 'Admin', 'Test', '0600000001', 'h', 'admin', 1)`
  ).run().lastInsertRowid
);
const memberId = Number(
  db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, notify_booking)
     VALUES ('membre@test.local', 'Jean Dupont', 'Jean', 'Dupont', '0600000002', 'h', 'member', 1, 1)`
  ).run().lastInsertRowid
);

const privateOfficeId = Number(
  db.prepare(
    `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, color, active)
     VALUES ('Bureau privé', 'room', 'PRIVATE_OFFICE', 1, 1, 1, 0, '#1C3155', 1)`
  ).run().lastInsertRowid
);

let refSeq = 1;
function createReservation({
  userId = memberId,
  spaceId = privateOfficeId,
  status = 'confirmed',
  hoursFromNowStart = 24,
  hoursFromNowEnd = 26,
  voucherCode = null,
  accessPin = null,
} = {}) {
  const startAt = new Date(Date.now() + hoursFromNowStart * 3600_000).toISOString();
  const endAt = new Date(Date.now() + hoursFromNowEnd * 3600_000).toISOString();
  const ref = `CAZ-TEST-${String(refSeq++).padStart(4, '0')}`;
  const info = db.prepare(
    `INSERT INTO reservations (user_id, space_id, start_at, end_at, status, price_cents, payment_status, ref, voucher_code, access_pin)
     VALUES (?, ?, ?, ?, ?, 2500, 'paid', ?, ?, ?)`
  ).run(userId, spaceId, startAt, endAt, status, ref, voucherCode, accessPin);
  return Number(info.lastInsertRowid);
}

// Serveur Express pour tester les routes admin.
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const uid = Number(req.headers['x-test-uid']);
  if (uid === adminId) req.user = { id: adminId, role: 'admin', email: 'admin@test.local' };
  else if (uid === memberId) req.user = { id: memberId, role: 'member', email: 'membre@test.local' };
  next();
});
app.use('/api/admin', adminRouter);

const apiServer = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const apiBase = `http://127.0.0.1:${apiServer.address().port}`;

test.after(() => {
  apiServer.closeAllConnections?.();
  apiServer.close();
  unifiServer.closeAllConnections?.();
  unifiServer.close();
  accessServer.closeAllConnections?.();
  accessServer.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. UniFi Network (unifi.js)
// ═════════════════════════════════════════════════════════════════════════════

test('UniFi Network : appels concurrents → un seul GET /sites et un seul POST /vouchers', async () => {
  const resId = createReservation();
  let sitesCalls = 0;
  let postCalls = 0;

  unifiHandler = async ({ method, path: p, headers }) => {
    assert.equal(headers['x-api-key'], 'test-key');
    if (method === 'GET' && p === '/proxy/network/integration/v1/sites') {
      sitesCalls++;
      return { status: 200, body: { data: [{ id: 'site-1', internalReference: 'default' }] } };
    }
    if (method === 'POST' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers') {
      postCalls++;
      // Petit délai pour garantir que les deux appels entrent bien en concurrence.
      await new Promise((r) => setTimeout(r, 20));
      return { status: 201, body: { data: [{ id: 'v-conc', code: '1111122222' }] } };
    }
    return { status: 404, body: { error: 'unexpected' } };
  };

  const [c1, c2] = await Promise.all([
    ensureVoucherForReservation(resId),
    ensureVoucherForReservation(resId),
  ]);

  assert.equal(c1, '11111-22222');
  assert.equal(c2, '11111-22222');
  assert.equal(sitesCalls, 1);
  assert.equal(postCalls, 1);
});

test('UniFi Network : retry automatique sur 503 puis 429 (Retry-After: 0) avant succès', async () => {
  const resId = createReservation();
  let postAttempt = 0;

  unifiHandler = async ({ method, path: p }) => {
    if (method === 'GET' && p === '/proxy/network/integration/v1/sites') {
      return { status: 200, body: { data: [{ id: 'site-1', internalReference: 'default' }] } };
    }
    if (method === 'POST' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers') {
      postAttempt++;
      if (postAttempt === 1) return { status: 503, body: { error: 'unavailable' } };
      if (postAttempt === 2) return { status: 429, headers: { 'Retry-After': '0' }, body: { error: 'rate_limit' } };
      return { status: 201, body: { data: [{ id: 'v-retry', code: '9876543210' }] } };
    }
    return { status: 404, body: {} };
  };

  const code = await ensureVoucherForReservation(resId);
  assert.equal(postAttempt, 3);
  assert.equal(code, '98765-43210');

  const row = db.prepare(`SELECT voucher_code, voucher_id FROM reservations WHERE id = ?`).get(resId);
  assert.equal(row.voucher_code, '98765-43210');
  assert.equal(row.voucher_id, 'v-retry');
});

test('UniFi Network : relecture GET /vouchers/:vid quand POST ne renvoie que { id }', async () => {
  const resId = createReservation();
  let getCalled = false;

  unifiHandler = async ({ method, path: p }) => {
    if (method === 'POST' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers') {
      return { status: 201, body: { id: 'vid-42' } };
    }
    if (method === 'GET' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers/vid-42') {
      getCalled = true;
      return { status: 200, body: { data: [{ id: 'vid-42', code: '1234567890' }] } };
    }
    return { status: 404, body: {} };
  };

  const code = await ensureVoucherForReservation(resId);
  assert.equal(getCalled, true);
  assert.equal(code, '12345-67890');

  const row = db.prepare(`SELECT voucher_code FROM reservations WHERE id = ?`).get(resId);
  assert.equal(row.voucher_code, '12345-67890');
});

test('UniFi Network : voucher sans code même après GET → voucher_code reste NULL et voucher_failed journalisé', async () => {
  const resId = createReservation();

  unifiHandler = async ({ method, path: p }) => {
    if (method === 'POST' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers') {
      return { status: 201, body: { id: 'vid-empty' } };
    }
    if (method === 'GET' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers/vid-empty') {
      return { status: 200, body: { data: [{ id: 'vid-empty', code: '' }] } };
    }
    return { status: 404, body: {} };
  };

  const code = await ensureVoucherForReservation(resId);
  assert.equal(code, null);

  const row = db.prepare(`SELECT voucher_code FROM reservations WHERE id = ?`).get(resId);
  assert.equal(row.voucher_code, null);

  const evt = db.prepare(
    `SELECT event_type, details_json FROM reservation_events WHERE reservation_id = ? AND event_type = 'voucher_failed'`
  ).get(resId);
  assert.ok(evt, 'un événement voucher_failed doit être enregistré');
});

test("UniFi Network : rattrapage d'une réservation ayant voucher_code = '' en base", async () => {
  const resId = createReservation({ voucherCode: '' });

  unifiHandler = async ({ method, path: p }) => {
    if (method === 'POST' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers') {
      return { status: 201, body: { data: [{ id: 'v-blank', code: '5555566666' }] } };
    }
    return { status: 404, body: {} };
  };

  const code = await ensureVoucherForReservation(resId);
  assert.equal(code, '55555-66666');

  const row = db.prepare(`SELECT voucher_code FROM reservations WHERE id = ?`).get(resId);
  assert.equal(row.voucher_code, '55555-66666');
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. UniFi Access (unifiAccess.js)
// ═════════════════════════════════════════════════════════════════════════════

test('UniFi Access : retry automatique sur 502 puis succès → PIN généré et sauvegardé', async () => {
  const resId = createReservation();
  let visitorAttempt = 0;

  accessHandler = async ({ method, path: p, headers }) => {
    assert.equal(headers.authorization, 'Bearer test-token');
    if (method === 'GET' && p === '/api/v1/developer/doors') {
      return { status: 200, body: { code: 'SUCCESS', data: [{ id: 'door-uuid-1', name: 'door-1' }] } };
    }
    if (method === 'POST' && p === '/api/v1/developer/visitors') {
      visitorAttempt++;
      if (visitorAttempt === 1) return { status: 502, body: { code: 'BAD_GATEWAY', msg: 'upstream' } };
      return { status: 200, body: { code: 'SUCCESS', data: { id: 'vis-1' } } };
    }
    if (method === 'POST' && p === '/api/v1/developer/credentials/pin_codes') {
      return { status: 200, body: { code: 'SUCCESS', data: '482910' } };
    }
    if (method === 'PUT' && p === '/api/v1/developer/visitors/vis-1/pin_codes') {
      return { status: 200, body: { code: 'SUCCESS', data: {} } };
    }
    return { status: 404, body: {} };
  };

  const pin = await ensureAccessPinForReservation(resId);
  assert.equal(visitorAttempt, 2);
  assert.equal(pin, '482910');

  const row = db.prepare(`SELECT access_pin, access_visitor_id FROM reservations WHERE id = ?`).get(resId);
  assert.equal(row.access_pin, '482910');
  assert.equal(row.access_visitor_id, 'vis-1');
});

test('UniFi Access : rollback DELETE /visitors/:id?is_force=true si pin_codes échoue 3× en 500', async () => {
  const resId = createReservation();
  let pinAttempts = 0;
  let deleteCalledWith = null;

  accessHandler = async ({ method, path: p, query }) => {
    if (method === 'POST' && p === '/api/v1/developer/visitors') {
      return { status: 200, body: { code: 'SUCCESS', data: { id: 'vis-orphan' } } };
    }
    if (method === 'POST' && p === '/api/v1/developer/credentials/pin_codes') {
      pinAttempts++;
      return { status: 500, body: { code: 'INTERNAL_ERROR', msg: 'boom' } };
    }
    if (method === 'DELETE' && p === '/api/v1/developer/visitors/vis-orphan') {
      deleteCalledWith = `${p}${query}`;
      return { status: 200, body: { code: 'SUCCESS', data: {} } };
    }
    return { status: 404, body: {} };
  };

  const pin = await ensureAccessPinForReservation(resId);
  assert.equal(pin, null);
  assert.equal(pinAttempts, 3);
  assert.equal(deleteCalledWith, '/api/v1/developer/visitors/vis-orphan?is_force=true');

  const row = db.prepare(`SELECT access_pin, access_visitor_id FROM reservations WHERE id = ?`).get(resId);
  assert.equal(row.access_pin, null);
  assert.equal(row.access_visitor_id, null);
});

test('UniFi Access : appels concurrents → un seul visiteur créé', async () => {
  const resId = createReservation();
  let visitorCreates = 0;

  accessHandler = async ({ method, path: p }) => {
    if (method === 'POST' && p === '/api/v1/developer/visitors') {
      visitorCreates++;
      await new Promise((r) => setTimeout(r, 20));
      return { status: 200, body: { code: 'SUCCESS', data: { id: 'vis-conc' } } };
    }
    if (method === 'POST' && p === '/api/v1/developer/credentials/pin_codes') {
      return { status: 200, body: { code: 'SUCCESS', data: '739104' } };
    }
    if (method === 'PUT' && p === '/api/v1/developer/visitors/vis-conc/pin_codes') {
      return { status: 200, body: { code: 'SUCCESS', data: {} } };
    }
    return { status: 404, body: {} };
  };

  const [p1, p2] = await Promise.all([
    ensureAccessPinForReservation(resId),
    ensureAccessPinForReservation(resId),
  ]);

  assert.equal(p1, '739104');
  assert.equal(p2, '739104');
  assert.equal(visitorCreates, 1);
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Rattrapage (codeRecovery.js) & Routes Admin (admin.js)
// ═════════════════════════════════════════════════════════════════════════════

test('codeRecovery + routes admin : détection, rattrapage, e-mail et permissions', async () => {
  // Nettoyer les réservations précédentes pour isoler la liste manquante.
  db.prepare(`DELETE FROM email_log`).run();
  db.prepare(`DELETE FROM reservations`).run();

  // 1. Résa confirmée à venir sans codes sur PRIVATE_OFFICE (« Bureau privé »).
  const targetResId = createReservation({
    hoursFromNowStart: 48,
    hoursFromNowEnd: 52,
    voucherCode: null,
    accessPin: null,
  });
  // 2. Résa passée sans codes (ne doit pas remonter).
  createReservation({
    hoursFromNowStart: -48,
    hoursFromNowEnd: -44,
    voucherCode: null,
    accessPin: null,
  });
  // 3. Résa annulée à venir sans codes (ne doit pas remonter).
  createReservation({
    status: 'cancelled',
    hoursFromNowStart: 72,
    hoursFromNowEnd: 76,
    voucherCode: null,
    accessPin: null,
  });

  // listReservationsMissingCodes() ne remonte que la résa confirmée à venir.
  const missing = listReservationsMissingCodes();
  assert.equal(missing.length, 1);
  assert.equal(missing[0].id, targetResId);
  assert.equal(missing[0].space_name, 'Bureau privé');

  // Route GET /api/admin/reservations/missing-codes : 403 membre, 200 admin.
  const forbiddenGet = await fetch(`${apiBase}/api/admin/reservations/missing-codes`, {
    headers: { 'x-test-uid': String(memberId) },
  });
  assert.equal(forbiddenGet.status, 403);

  const okGet = await fetch(`${apiBase}/api/admin/reservations/missing-codes`, {
    headers: { 'x-test-uid': String(adminId) },
  });
  assert.equal(okGet.status, 200);
  const okGetBody = await okGet.json();
  assert.equal(okGetBody.reservations.length, 1);
  assert.equal(okGetBody.reservations[0].id, targetResId);

  // Configuration des contrôleurs pour le rattrapage des deux codes.
  unifiHandler = async ({ method, path: p }) => {
    if (method === 'POST' && p === '/proxy/network/integration/v1/sites/site-1/hotspot/vouchers') {
      return { status: 201, body: { data: [{ id: 'v-rec', code: '2468013579' }] } };
    }
    return { status: 404, body: {} };
  };
  accessHandler = async ({ method, path: p }) => {
    if (method === 'POST' && p === '/api/v1/developer/visitors') {
      return { status: 200, body: { code: 'SUCCESS', data: { id: 'vis-rec' } } };
    }
    if (method === 'POST' && p === '/api/v1/developer/credentials/pin_codes') {
      return { status: 200, body: { code: 'SUCCESS', data: '619283' } };
    }
    if (method === 'PUT' && p === '/api/v1/developer/visitors/vis-rec/pin_codes') {
      return { status: 200, body: { code: 'SUCCESS', data: {} } };
    }
    return { status: 404, body: {} };
  };

  // Exécution du rattrapage automatique.
  const rec = await recoverMissingCodes();
  assert.equal(rec.checked, 1);
  assert.equal(rec.recovered, 1);

  // Vérification des codes enregistrés et de la tentative d'e-mail.
  const updated = db.prepare(
    `SELECT r.*, s.name AS space_name
       FROM reservations r JOIN spaces s ON s.id = r.space_id
      WHERE r.id = ?`
  ).get(targetResId);
  assert.equal(updated.voucher_code, '24680-13579');
  assert.equal(updated.access_pin, '619283');
  assert.equal(listReservationsMissingCodes().length, 0);

  const emailLog = db.prepare(
    `SELECT template_code, to_user_id FROM email_log WHERE template_code = 'booking_confirmation' ORDER BY id DESC LIMIT 1`
  ).get();
  assert.ok(emailLog, 'une tentative de mail booking_confirmation doit être journalisée dans email_log');
  assert.equal(emailLog.to_user_id, memberId);

  const vars = reservationVars(updated);
  assert.equal(vars.wifi_voucher, '24680-13579');
  assert.equal(vars.access_pin, '619283');
  const rendered = renderTemplate('booking_confirmation', vars);
  assert.ok(rendered && rendered.html.includes('24680-13579'), 'le rendu e-mail doit contenir le code Wi-Fi');
  assert.ok(rendered && rendered.html.includes('619283'), 'le rendu e-mail doit contenir le PIN porte');

  // Route POST /api/admin/reservations/:id/resend-codes : 403 membre, 200 admin.
  const forbiddenPost = await fetch(`${apiBase}/api/admin/reservations/${targetResId}/resend-codes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(memberId) },
    body: JSON.stringify({}),
  });
  assert.equal(forbiddenPost.status, 403);

  const okPost = await fetch(`${apiBase}/api/admin/reservations/${targetResId}/resend-codes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(adminId) },
    body: JSON.stringify({}),
  });
  assert.equal(okPost.status, 200);
  const okPostBody = await okPost.json();
  assert.equal(okPostBody.ok, true);
  assert.equal(okPostBody.voucher_code, '24680-13579');
  assert.equal(okPostBody.access_pin, '619283');
});
