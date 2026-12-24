// Tests du workflow de demande de suppression de compte (préavis 30 jours) :
//   - DELETE /api/auth/me : verrouillage immédiat, sessions détruites, login bloqué (403),
//     e-mails membre + admin, Brevo non appelé, tâche admin `deletion_requests`.
//   - POST /api/admin/users/:id/cancel-deletion : réactivation du compte et login restauré.
//   - purgeExpiredDeletionRequests() : suppression automatique après 30 jours + Brevo + e-mail.
//   - DELETE /api/admin/users/:id : suppression immédiate + Brevo + e-mail de confirmation.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-account-deletion-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SCRYPT_N = '16384';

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

const { db } = await import('../src/db.js');
const { hashPassword, createSession, resolveSession } = await import('../src/auth.js');
const { purgeExpiredDeletionRequests } = await import('../src/lib/users.js');
const settings = await import('../src/lib/settings.js');
const { default: nodemailer } = await import('nodemailer');
const { authRouter } = await import('../src/routes/auth.js');
const { adminRouter } = await import('../src/routes/admin.js');

test.after(() => {
  db.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function stubFetch() {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, method: opts.method || 'GET', body });
    return { ok: true, status: 204, statusText: 'No Content', text: async () => '' };
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

function stubSmtp() {
  const sent = [];
  const orig = nodemailer.createTransport;
  nodemailer.createTransport = () => ({
    sendMail: async (msg) => {
      sent.push(msg);
      return { messageId: `<smtp-${sent.length}@test>` };
    },
  });
  return { sent, restore: () => { nodemailer.createTransport = orig; } };
}

function dispatch(router, { method = 'GET', url = '/', body = undefined, user = null, cookies = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = {
      method: method.toUpperCase(),
      url,
      originalUrl: url,
      baseUrl: '',
      headers: { host: 'localhost' },
      body: body ?? {},
      query: {},
      params: {},
      cookies,
      ip: '127.0.0.1',
      protocol: 'http',
      secure: false,
      user,
      get(name) { return this.headers[String(name).toLowerCase()]; },
      header(name) { return this.get(name); },
    };

    let settled = false;
    const res = {
      statusCode: 200,
      _headers: {},
      _cookies: {},
      _clearedCookies: [],
      _body: null,
      headersSent: false,
      locals: {},
      status(c) { this.statusCode = c; return this; },
      set(k, v) { return this.setHeader(k, v); },
      setHeader(k, v) { this._headers[String(k).toLowerCase()] = v; return this; },
      getHeader(k) { return this._headers[String(k).toLowerCase()]; },
      removeHeader(k) { delete this._headers[String(k).toLowerCase()]; },
      cookie(name, val, opts) { this._cookies[name] = { val, opts }; return this; },
      clearCookie(name, opts) { this._clearedCookies.push({ name, opts }); return this; },
      json(b) { this._body = b; this.headersSent = true; finish(); return this; },
      send(b) { this._body = b; this.headersSent = true; finish(); return this; },
      end(b) { if (b !== undefined) this._body = b; this.headersSent = true; finish(); return this; },
    };
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve({
          status: res.statusCode,
          body: res._body,
          headers: res._headers,
          cookies: res._cookies,
          clearedCookies: res._clearedCookies,
        });
      }
    };

    router.handle(req, res, (err) => {
      if (err) reject(err);
      else if (!settled) { res.statusCode = 404; finish(); }
    });
  });
}

const waitBackground = () => new Promise((r) => setTimeout(r, 30));

function resetDb() {
  db.exec(`
    DELETE FROM trash_items;
    DELETE FROM email_log;
    DELETE FROM sessions;
    DELETE FROM email_verifications;
    DELETE FROM password_resets;
    DELETE FROM reservations;
    DELETE FROM newsletter_subscribers;
    DELETE FROM users;
  `);
  db.prepare(`DELETE FROM app_settings WHERE key IN ('brevo', 'smtp', 'mail')`).run();
}

function insertUser({ email, first = 'Jean', last = 'Dupont', role = 'member', password = 'Password!2026' }) {
  return Number(db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, notify_marketing, notify_booking)
     VALUES (?, ?, ?, ?, '0601020304', ?, ?, 1, 1, 1)`
  ).run(email, `${first} ${last}`, first, last, hashPassword(password), role).lastInsertRowid);
}

test('DELETE /api/auth/me verrouille le compte, détruit les sessions, bloque le login (403), envoie les e-mails et remonte dans /tasks', async () => {
  resetDb();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 10, newsletter_list_id: 20 });
  settings.setMail({ provider: 'smtp', daily_limit: 0, marketing_reserve: 0 });
  settings.setSetting('smtp', { host: 'smtp.exemple.test', port: 587, from_email: 'no-reply@cazalia.fr' });

  const adminId = insertUser({ email: 'admin@exemple.test', first: 'Admin', role: 'admin' });
  const memberId = insertUser({ email: 'membre@exemple.test', first: 'Marie', last: 'Curie', role: 'member', password: 'Secret!Password99' });
  const session = createSession(memberId);
  assert.ok(resolveSession(session.id));

  const f = stubFetch();
  const s = stubSmtp();
  try {
    const delRes = await dispatch(authRouter, {
      method: 'DELETE',
      url: '/me',
      body: { confirm: 'SUPPRIMER' },
      user: {
        id: memberId,
        email: 'membre@exemple.test',
        first_name: 'Marie',
        display_name: 'Marie Curie',
        role: 'member',
      },
      cookies: { cowork_sid: session.id },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.ok, true);
    assert.equal(delRes.body.status, 'deletion_requested');
    assert.ok(delRes.body.deletion_scheduled_at);

    await waitBackground();

    // Session immédiatement rejetée et détruite
    assert.equal(resolveSession(session.id), null);

    // Login bloqué avec 403 COMPTE_EN_COURS_DE_SUPPRESSION
    const loginRes = await dispatch(authRouter, {
      method: 'POST',
      url: '/login',
      body: { email: 'membre@exemple.test', password: 'Secret!Password99' },
    });
    assert.equal(loginRes.status, 403);
    assert.equal(loginRes.body.error, 'COMPTE_EN_COURS_DE_SUPPRESSION');
    assert.match(loginRes.body.message, /contact@cazalia\.fr/);

    // Brevo NON appelé lors de la demande
    assert.equal(f.calls.length, 0);

    // E-mails envoyés (membre + admin)
    assert.equal(s.sent.length, 2);
    const recipients = s.sent.map((m) => m.to);
    assert.ok(recipients.includes('membre@exemple.test'));
    assert.ok(recipients.includes('contact@cazalia.fr'));

    // Visible dans GET /api/admin/tasks -> deletion_requests
    const tasksRes = await dispatch(adminRouter, {
      method: 'GET',
      url: '/tasks',
      user: { id: adminId, email: 'admin@exemple.test', role: 'admin' },
    });
    assert.equal(tasksRes.status, 200);
    assert.equal(tasksRes.body.deletion_requests.length, 1);
    assert.equal(tasksRes.body.deletion_requests[0].id, memberId);
    assert.equal(tasksRes.body.deletion_requests[0].email, 'membre@exemple.test');
  } finally {
    f.restore();
    s.restore();
  }
});

test('POST /api/admin/users/:id/cancel-deletion réactive le compte et autorise à nouveau la connexion', async () => {
  resetDb();
  const adminId = insertUser({ email: 'admin@exemple.test', first: 'Admin', role: 'admin' });
  const memberId = insertUser({ email: 'reprise@exemple.test', first: 'Luc', role: 'member', password: 'Secret!Password99' });

  await dispatch(authRouter, {
    method: 'DELETE',
    url: '/me',
    body: { confirm: 'SUPPRIMER' },
    user: { id: memberId, email: 'reprise@exemple.test', first_name: 'Luc', display_name: 'Luc Dupont', role: 'member' },
  });

  // Bloqué avant annulation
  const blocked = await dispatch(authRouter, {
    method: 'POST',
    url: '/login',
    body: { email: 'reprise@exemple.test', password: 'Secret!Password99' },
  });
  assert.equal(blocked.status, 403);

  // Annulation par l'admin
  const cancelRes = await dispatch(adminRouter, {
    method: 'POST',
    url: `/users/${memberId}/cancel-deletion`,
    user: { id: adminId, email: 'admin@exemple.test', role: 'admin' },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.ok, true);
  assert.equal(cancelRes.body.user.deletion_requested_at, null);
  assert.equal(cancelRes.body.user.deletion_scheduled_at, null);

  // Connexion à nouveau fonctionnelle
  const loginRes = await dispatch(authRouter, {
    method: 'POST',
    url: '/login',
    body: { email: 'reprise@exemple.test', password: 'Secret!Password99' },
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.body.user.id, memberId);
});

test('purgeExpiredDeletionRequests() supprime uniquement les comptes arrivés à échéance, appelle Brevo et envoie la confirmation', async () => {
  resetDb();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 10, newsletter_list_id: 20 });
  settings.setMail({ provider: 'smtp', daily_limit: 0, marketing_reserve: 0 });
  settings.setSetting('smtp', { host: 'smtp.exemple.test', port: 587, from_email: 'no-reply@cazalia.fr' });

  const expiredId = insertUser({ email: 'expire@exemple.test', first: 'Paul', role: 'member' });
  const futureId = insertUser({ email: 'futur@exemple.test', first: 'Claire', role: 'member' });

  const pastIso = new Date(Date.now() - 60_000).toISOString();
  const futureIso = new Date(Date.now() + 10 * 86_400_000).toISOString();
  db.prepare(`UPDATE users SET deletion_requested_at = ?, deletion_scheduled_at = ? WHERE id = ?`).run(pastIso, pastIso, expiredId);
  db.prepare(`UPDATE users SET deletion_requested_at = ?, deletion_scheduled_at = ? WHERE id = ?`).run(pastIso, futureIso, futureId);

  const f = stubFetch();
  const s = stubSmtp();
  try {
    const purged = await purgeExpiredDeletionRequests();
    assert.equal(purged, 1);

    // Compte expiré supprimé, compte futur conservé
    assert.equal(db.prepare(`SELECT id FROM users WHERE id = ?`).get(expiredId), undefined);
    assert.ok(db.prepare(`SELECT id FROM users WHERE id = ?`).get(futureId));

    // Brevo appelé pour expire@exemple.test
    assert.equal(f.calls.length, 3);
    assert.equal(f.calls[2].method, 'DELETE');
    assert.equal(f.calls[2].url, 'https://api.brevo.com/v3/contacts/expire%40exemple.test');

    // E-mail de confirmation envoyé
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].to, 'expire@exemple.test');
  } finally {
    f.restore();
    s.restore();
  }
});

test('DELETE /api/admin/users/:id envoie aussi l’e-mail de confirmation de suppression', async () => {
  resetDb();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 10, newsletter_list_id: 20 });
  settings.setMail({ provider: 'smtp', daily_limit: 0, marketing_reserve: 0 });
  settings.setSetting('smtp', { host: 'smtp.exemple.test', port: 587, from_email: 'no-reply@cazalia.fr' });

  const adminId = insertUser({ email: 'admin@exemple.test', role: 'admin' });
  const memberId = insertUser({ email: 'direct@exemple.test', first: 'Nina', role: 'member' });

  const f = stubFetch();
  const s = stubSmtp();
  try {
    const r = await dispatch(adminRouter, {
      method: 'DELETE',
      url: `/users/${memberId}`,
      body: { confirm: 'SUPPRIMER' },
      user: { id: adminId, email: 'admin@exemple.test', role: 'admin' },
    });
    assert.equal(r.status, 200);
    await waitBackground();

    assert.equal(db.prepare(`SELECT id FROM users WHERE id = ?`).get(memberId), undefined);
    assert.equal(f.calls.length, 3);
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].to, 'direct@exemple.test');
  } finally {
    f.restore();
    s.restore();
  }
});
