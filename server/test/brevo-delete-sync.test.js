// Tests de la synchronisation de suppression Brevo lors de la suppression
// d'un membre Cazalia (DELETE /api/admin/users/:id et DELETE /api/auth/me).
//
// Aucun appel réseau réel ni socket HTTP : `fetch` est remplacé par une doublure
// et les routeurs Express sont exécutés en mémoire.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-brevo-delete-sync-'));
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
const settings = await import('../src/lib/settings.js');
const brevo = await import('../src/lib/brevo.js');
const { deleteContactFromBrevo } = await import('../src/lib/newsletter.js');
const { authRouter } = await import('../src/routes/auth.js');
const { adminRouter } = await import('../src/routes/admin.js');

test.after(() => {
  db.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function stubFetch(handler) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    const rec = { url, method: opts.method || 'GET', headers: opts.headers || {}, body };
    calls.push(rec);
    if (handler) return handler(rec, calls.length - 1);
    return { ok: true, status: 204, statusText: 'No Content', text: async () => '' };
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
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
      setHeader(k, v) { this._headers[String(k).toLowerCase()] = v; },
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

const waitBackground = () => new Promise((r) => setTimeout(r, 25));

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
  db.prepare(`DELETE FROM app_settings WHERE key IN ('brevo', 'qonto')`).run();
}

function insertUser({ email, first = 'Jean', last = 'Dupont', role = 'member' }) {
  return Number(db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, notify_marketing, notify_booking)
     VALUES (?, ?, ?, ?, '0601020304', 'x:y', ?, 1, 1, 1)`
  ).run(email, `${first} ${last}`, first, last, role).lastInsertRowid);
}

function configureBrevo({ contactsListId = 10, newsletterListId = 20 } = {}) {
  settings.setBrevo({
    api_key: 'xkeysib-test-key',
    contacts_list_id: contactsListId,
    newsletter_list_id: newsletterListId,
  });
}

// ── brevo.deleteContact ──────────────────────────────────────────────────────

test('brevo.deleteContact appelle DELETE /contacts/:email et traite 404 comme ok: true', async () => {
  const f = stubFetch((rec) => {
    if (rec.url.includes('absent%40exemple.test')) {
      return { ok: false, status: 404, statusText: 'Not Found', text: async () => JSON.stringify({ code: 'document_not_found', message: 'Contact does not exist' }) };
    }
    if (rec.url.includes('erreur%40exemple.test')) {
      return { ok: false, status: 500, statusText: 'Internal Server Error', text: async () => JSON.stringify({ message: 'Server error' }) };
    }
    return { ok: true, status: 204, statusText: 'No Content', text: async () => '' };
  });

  try {
    const resOk = await brevo.deleteContact({ apiKey: 'k', email: 'alice+1@exemple.test' });
    assert.deepEqual(resOk, { ok: true });
    assert.equal(f.calls[0].method, 'DELETE');
    assert.equal(f.calls[0].url, 'https://api.brevo.com/v3/contacts/alice%2B1%40exemple.test');
    assert.equal(f.calls[0].headers['api-key'], 'k');

    const res404 = await brevo.deleteContact({ apiKey: 'k', email: 'absent@exemple.test' });
    assert.deepEqual(res404, { ok: true });

    await assert.rejects(
      () => brevo.deleteContact({ apiKey: 'k', email: 'erreur@exemple.test' }),
      /Brevo 500/
    );
  } finally {
    f.restore();
  }
});

// ── deleteContactFromBrevo ───────────────────────────────────────────────────

test('deleteContactFromBrevo retire des deux listes, supprime le contact Brevo et nettoie newsletter_subscribers', async () => {
  resetDb();
  configureBrevo({ contactsListId: 11, newsletterListId: 22 });
  db.prepare(
    `INSERT INTO newsletter_subscribers (email, first_name, subscribed, source) VALUES (?, 'Alice', 1, 'public')`
  ).run('Alice@Exemple.test');

  const f = stubFetch();
  try {
    const res = await deleteContactFromBrevo('  ALICE@Exemple.test ');
    assert.deepEqual(res, { deleted: true });

    assert.equal(f.calls.length, 3);
    assert.equal(f.calls[0].method, 'POST');
    assert.equal(f.calls[0].url, 'https://api.brevo.com/v3/contacts/lists/11/contacts/remove');
    assert.deepEqual(f.calls[0].body, { emails: ['alice@exemple.test'] });

    assert.equal(f.calls[1].method, 'POST');
    assert.equal(f.calls[1].url, 'https://api.brevo.com/v3/contacts/lists/22/contacts/remove');
    assert.deepEqual(f.calls[1].body, { emails: ['alice@exemple.test'] });

    assert.equal(f.calls[2].method, 'DELETE');
    assert.equal(f.calls[2].url, 'https://api.brevo.com/v3/contacts/alice%40exemple.test');

    const remaining = db.prepare(`SELECT * FROM newsletter_subscribers WHERE LOWER(email) = LOWER(?)`).get('alice@exemple.test');
    assert.equal(remaining, undefined);
  } finally {
    f.restore();
  }
});

test('deleteContactFromBrevo ne lève jamais d’erreur quand Brevo n’est pas configuré ou en cas de panne', async () => {
  resetDb();
  db.prepare(
    `INSERT INTO newsletter_subscribers (email, first_name, subscribed, source) VALUES (?, 'Bob', 1, 'public')`
  ).run('bob@exemple.test');

  const f1 = stubFetch();
  try {
    const resUnconf = await deleteContactFromBrevo('bob@exemple.test');
    assert.equal(resUnconf.deleted, false);
    assert.equal(resUnconf.reason, 'BREVO_NON_CONFIGURE');
    assert.equal(f1.calls.length, 0);

    const remaining = db.prepare(`SELECT * FROM newsletter_subscribers WHERE LOWER(email) = LOWER(?)`).get('bob@exemple.test');
    assert.equal(remaining, undefined);

    const resInvalid = await deleteContactFromBrevo('not-an-email');
    assert.equal(resInvalid.deleted, false);
    assert.equal(resInvalid.reason, 'EMAIL_INVALIDE');
  } finally {
    f1.restore();
  }

  configureBrevo({ contactsListId: 11, newsletterListId: 22 });
  const f2 = stubFetch(() => { throw new Error('Network down'); });
  try {
    const resErr = await deleteContactFromBrevo('bob@exemple.test');
    assert.equal(resErr.deleted, false);
    assert.ok(resErr.reason);
  } finally {
    f2.restore();
  }
});

// ── Routes DELETE /api/admin/users/:id et DELETE /api/auth/me ────────────────

test('DELETE /api/admin/users/:id supprime le compte, synchronise la suppression Brevo et n’appelle pas Qonto', async () => {
  resetDb();
  configureBrevo({ contactsListId: 101, newsletterListId: 202 });
  const adminId = insertUser({ email: 'admin@exemple.test', role: 'admin' });
  const memberId = insertUser({ email: 'membre@exemple.test', role: 'member' });

  const f = stubFetch();
  try {
    const r = await dispatch(adminRouter, {
      method: 'DELETE',
      url: `/users/${memberId}`,
      body: { confirm: 'SUPPRIMER' },
      user: { id: adminId, email: 'admin@exemple.test', role: 'admin' },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });

    await waitBackground();

    assert.equal(db.prepare(`SELECT id FROM users WHERE id = ?`).get(memberId), undefined);
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.every((c) => c.url.startsWith('https://api.brevo.com/v3/')));
    assert.equal(f.calls[0].url, 'https://api.brevo.com/v3/contacts/lists/101/contacts/remove');
    assert.equal(f.calls[1].url, 'https://api.brevo.com/v3/contacts/lists/202/contacts/remove');
    assert.equal(f.calls[2].method, 'DELETE');
    assert.equal(f.calls[2].url, 'https://api.brevo.com/v3/contacts/membre%40exemple.test');
  } finally {
    f.restore();
  }
});

test('DELETE /api/auth/me supprime le compte, synchronise la suppression Brevo et n’appelle pas Qonto', async () => {
  resetDb();
  configureBrevo({ contactsListId: 301, newsletterListId: 402 });
  const memberId = insertUser({ email: 'self@exemple.test', role: 'member' });

  const f = stubFetch();
  try {
    const r = await dispatch(authRouter, {
      method: 'DELETE',
      url: '/me',
      body: { confirm: 'SUPPRIMER' },
      user: { id: memberId, email: 'self@exemple.test', role: 'member' },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });

    await waitBackground();

    assert.equal(db.prepare(`SELECT id FROM users WHERE id = ?`).get(memberId), undefined);
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.every((c) => c.url.startsWith('https://api.brevo.com/v3/')));
    assert.equal(f.calls[0].url, 'https://api.brevo.com/v3/contacts/lists/301/contacts/remove');
    assert.equal(f.calls[1].url, 'https://api.brevo.com/v3/contacts/lists/402/contacts/remove');
    assert.equal(f.calls[2].method, 'DELETE');
    assert.equal(f.calls[2].url, 'https://api.brevo.com/v3/contacts/self%40exemple.test');
  } finally {
    f.restore();
  }
});
