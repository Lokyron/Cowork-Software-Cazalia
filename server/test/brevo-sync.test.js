// Tests de la synchronisation Brevo à deux niveaux (Contacts + Newsletter),
// de l'option `contacts_list_id`, et des préférences e-mail exposées en admin.
//
// Aucun appel réseau réel ni socket HTTP : `fetch` est remplacé par une doublure
// et les routeurs Express sont exécutés en mémoire. Exécution :
//   npm test          (depuis server/)

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-brevo-sync-'));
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
const { syncContact, syncUser, syncAllMembers } = await import('../src/lib/newsletter.js');
const { emailsRouter } = await import('../src/routes/emails.js');
const { newsletterRouter } = await import('../src/routes/newsletter.js');
const { authRouter } = await import('../src/routes/auth.js');
const { adminRouter } = await import('../src/routes/admin.js');

test.after(() => {
  db.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

// ── Doublures ────────────────────────────────────────────────────────────────

function stubFetch(handler) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    const rec = { url, method: opts.method || 'GET', headers: opts.headers || {}, body };
    calls.push(rec);
    if (handler) return handler(rec, calls.length - 1);
    return { ok: true, status: 201, statusText: 'Created', text: async () => '{}' };
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

/** Exécute un routeur Express en mémoire, sans ouvrir de socket TCP. */
function dispatch(router, { method = 'GET', url = '/', body = undefined, user = null } = {}) {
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
      cookies: {},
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
      _body: null,
      headersSent: false,
      locals: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this._headers[String(k).toLowerCase()] = v; },
      getHeader(k) { return this._headers[String(k).toLowerCase()]; },
      removeHeader(k) { delete this._headers[String(k).toLowerCase()]; },
      cookie(name, val, opts) { this._cookies[name] = { val, opts }; return this; },
      json(b) { this._body = b; this.headersSent = true; finish(); return this; },
      send(b) { this._body = b; this.headersSent = true; finish(); return this; },
      end(b) { if (b !== undefined) this._body = b; this.headersSent = true; finish(); return this; },
    };
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve({ status: res.statusCode, body: res._body, headers: res._headers, cookies: res._cookies });
      }
    };

    router.handle(req, res, (err) => {
      if (err) reject(err);
      else if (!settled) { res.statusCode = 404; finish(); }
    });
  });
}

const waitBackground = () => new Promise((r) => setTimeout(r, 25));

function resetUsersAndSettings() {
  db.exec(`DELETE FROM email_log; DELETE FROM sessions; DELETE FROM email_verifications; DELETE FROM password_resets; DELETE FROM reservations; DELETE FROM users;`);
  db.prepare(`DELETE FROM app_settings WHERE key = 'brevo'`).run();
}

function insertUser({ email, first = 'Jean', last = 'Dupont', role = 'member', notifyMarketing = 1, notifyBooking = 1 }) {
  return Number(db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, notify_marketing, notify_booking)
     VALUES (?, ?, ?, ?, '0601020304', 'x:y', ?, 1, ?, ?)`
  ).run(email, `${first} ${last}`, first, last, role, notifyMarketing, notifyBooking).lastInsertRowid);
}

// ── Tests unitaires ──────────────────────────────────────────────────────────

test('brevo.upsertContact omet listIds si vide et le transmet sinon', async () => {
  const f = stubFetch();
  try {
    await brevo.upsertContact({ apiKey: 'k', email: 'a@exemple.test', attributes: { PRENOM: 'Alice', NOM: 'Martin' } });
    await brevo.upsertContact({ apiKey: 'k', email: 'b@exemple.test', attributes: { PRENOM: 'Bob', NOM: '' }, listIds: [] });
    await brevo.upsertContact({ apiKey: 'k', email: 'c@exemple.test', attributes: { PRENOM: 'Chloé', NOM: 'Durand' }, listIds: [2, 3] });

    assert.equal(f.calls.length, 3);
    assert.equal('listIds' in f.calls[0].body, false);
    assert.equal('listIds' in f.calls[1].body, false);
    assert.deepEqual(f.calls[2].body.listIds, [2, 3]);
    assert.equal(f.calls[2].body.updateEnabled, true);
  } finally {
    f.restore();
  }
});

test('settings.setBrevo / getBrevo / getBrevoPublic gèrent contacts_list_id (optionnel)', () => {
  resetUsersAndSettings();
  const initial = settings.getBrevoPublic();
  assert.equal(initial.contacts_list_id, null);
  assert.equal(initial.newsletter_list_id, null);

  const pub1 = settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 4, newsletter_list_id: 9 });
  assert.equal(pub1.contacts_list_id, 4);
  assert.equal(pub1.newsletter_list_id, 9);
  assert.equal(settings.getBrevo().contactsListId, 4);
  assert.equal(settings.getBrevo().newsletterListId, 9);

  // Les valeurs non entières positives deviennent null, sans toucher à l'autre liste.
  const pub2 = settings.setBrevo({ contacts_list_id: -1 });
  assert.equal(pub2.contacts_list_id, null);
  assert.equal(pub2.newsletter_list_id, 9);

  // `true` ne doit jamais être converti en liste #1.
  const pub3 = settings.setBrevo({ contacts_list_id: true });
  assert.equal(pub3.contacts_list_id, null);
});

test('syncUser / syncContact : sans clé Brevo -> BREVO_NON_CONFIGURE sans appel réseau', async () => {
  resetUsersAndSettings();
  const uid = insertUser({ email: 'sans-cle@exemple.test' });
  const f = stubFetch();
  try {
    const r1 = await syncUser(uid);
    const r2 = await syncContact({ email: 'x@exemple.test', subscribed: true });
    assert.deepEqual(r1, { synced: false, reason: 'BREVO_NON_CONFIGURE' });
    assert.deepEqual(r2, { synced: false, reason: 'BREVO_NON_CONFIGURE' });
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test('syncUser : fonctionne avec newsletter_list_id = null et contacts_list_id = null (Brevo Contacts seul)', async () => {
  resetUsersAndSettings();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: null, newsletter_list_id: null });
  const uidOptIn = insertUser({ email: 'optin@exemple.test', first: 'Alice', last: 'Lemaire', notifyMarketing: 1 });
  const uidOptOut = insertUser({ email: 'optout@exemple.test', first: 'Marc', last: 'Petit', notifyMarketing: 0 });

  const f = stubFetch();
  try {
    const r1 = await syncUser(uidOptIn);
    const r2 = await syncUser(uidOptOut);
    assert.equal(r1.synced, true);
    assert.equal(r2.synced, true);
    assert.equal(f.calls.length, 2);

    assert.equal(f.calls[0].url, 'https://api.brevo.com/v3/contacts');
    assert.deepEqual(f.calls[0].body, {
      email: 'optin@exemple.test',
      attributes: { PRENOM: 'Alice', NOM: 'Lemaire' },
      updateEnabled: true,
    });
    assert.deepEqual(f.calls[1].body, {
      email: 'optout@exemple.test',
      attributes: { PRENOM: 'Marc', NOM: 'Petit' },
      updateEnabled: true,
    });
  } finally {
    f.restore();
  }
});

test('syncUser : synchronisation à deux niveaux (contactsListId + newsletterListId, opt-in et opt-out)', async () => {
  resetUsersAndSettings();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 2, newsletter_list_id: 5 });
  const uidIn = insertUser({ email: 'in@exemple.test', first: 'Emma', last: 'Roy', notifyMarketing: 1 });
  const uidOut = insertUser({ email: 'out@exemple.test', first: 'Luc', last: 'Morel', notifyMarketing: 0 });

  const f = stubFetch();
  try {
    assert.equal((await syncUser(uidIn)).synced, true);
    assert.equal((await syncUser(uidOut)).synced, true);

    // 1er appel : upsert opt-in dans [2, 5]
    // 2e appel : upsert opt-out dans [2]
    // 3e appel : retrait opt-out de la liste newsletter 5
    assert.equal(f.calls.length, 3);
    assert.deepEqual(f.calls[0].body.listIds, [2, 5]);
    assert.deepEqual(f.calls[1].body.listIds, [2]);
    assert.equal(f.calls[2].url, 'https://api.brevo.com/v3/contacts/lists/5/contacts/remove');
    assert.deepEqual(f.calls[2].body, { emails: ['out@exemple.test'] });
  } finally {
    f.restore();
  }
});

test('syncContact : ignore 400/404 au retrait de la liste newsletter mais remonte une erreur 400 sur upsertContact', async () => {
  resetUsersAndSettings();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 2, newsletter_list_id: 5 });

  // Cas 1 : upsertContact OK, removeContactFromList renvoie 400 -> toléré
  const f1 = stubFetch((rec) => {
    if (rec.url.endsWith('/contacts/remove')) {
      return { ok: false, status: 400, statusText: 'Bad Request', text: async () => JSON.stringify({ message: 'Contact not in list' }) };
    }
    return { ok: true, status: 201, statusText: 'Created', text: async () => '{}' };
  });
  try {
    const r = await syncContact({ email: 'absent@exemple.test', subscribed: false, firstName: 'Nora', lastName: 'B' });
    assert.equal(r.synced, true);
    assert.equal(f1.calls.length, 2);
  } finally {
    f1.restore();
  }

  // Cas 2 : upsertContact renvoie 400 pour un opt-out -> NE DOIT PAS être ignoré
  const f2 = stubFetch(() => ({
    ok: false, status: 400, statusText: 'Bad Request', text: async () => JSON.stringify({ message: 'Invalid parameter' }),
  }));
  try {
    const r = await syncContact({ email: 'ko@exemple.test', subscribed: false, firstName: 'Paul', lastName: 'C' });
    assert.equal(r.synced, false);
    assert.match(r.reason, /Invalid parameter/);
    assert.equal(f2.calls.length, 1);
  } finally {
    f2.restore();
  }
});

test('syncContact déduplique listIds si contacts_list_id === newsletter_list_id', async () => {
  resetUsersAndSettings();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 7, newsletter_list_id: 7 });
  const f = stubFetch();
  try {
    const r = await syncContact({ email: 'same@exemple.test', subscribed: true, firstName: 'Sam', lastName: 'Lee' });
    assert.equal(r.synced, true);
    assert.deepEqual(f.calls[0].body.listIds, [7]);
  } finally {
    f.restore();
  }
});

test('syncAllMembers synchronise admins et membres, même sans liste newsletter', async () => {
  resetUsersAndSettings();
  const rNoKey = await syncAllMembers();
  assert.deepEqual(rNoKey, { total: 0, subscribed: 0, ok: 0, failed: 0, reason: 'BREVO_NON_CONFIGURE' });

  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 10, newsletter_list_id: null });
  insertUser({ email: 'admin@exemple.test', first: 'Chef', last: 'Admin', role: 'admin', notifyMarketing: 0 });
  insertUser({ email: 'membre1@exemple.test', first: 'M1', last: 'A', role: 'member', notifyMarketing: 1 });
  insertUser({ email: 'ko@exemple.test', first: 'M2', last: 'B', role: 'member', notifyMarketing: 1 });

  const f = stubFetch((rec) => {
    if (rec.body?.email === 'ko@exemple.test') {
      return { ok: false, status: 500, statusText: 'Err', text: async () => JSON.stringify({ message: 'Boom' }) };
    }
    return { ok: true, status: 201, statusText: 'Created', text: async () => '{}' };
  });
  try {
    const res = await syncAllMembers();
    assert.deepEqual(res, { total: 3, subscribed: 2, ok: 2, failed: 1 });
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.some((c) => c.body.email === 'admin@exemple.test' && c.body.listIds[0] === 10));
  } finally {
    f.restore();
  }
});

// ── Tests des routes HTTP ────────────────────────────────────────────────────

test('POST /api/admin/email/newsletter/sync : 400 sans clé Brevo, 200 même sans newsletter_list_id', async () => {
  resetUsersAndSettings();
  const admin = { id: 1, role: 'admin', email: 'admin@exemple.test' };
  insertUser({ email: 'u1@exemple.test', notifyMarketing: 1 });

  const r400 = await dispatch(emailsRouter, { method: 'POST', url: '/newsletter/sync', user: admin });
  assert.equal(r400.status, 400);
  assert.equal(r400.body.error, 'BREVO_NON_CONFIGURE');

  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: null, newsletter_list_id: null });
  const f = stubFetch();
  try {
    const r200 = await dispatch(emailsRouter, { method: 'POST', url: '/newsletter/sync', user: admin });
    assert.equal(r200.status, 200);
    assert.deepEqual(r200.body, { ok: true, total: 1, subscribed: 1, synced: 1, failed: 0 });
  } finally {
    f.restore();
  }
});

test('POST /api/newsletter/subscribe : 503 sans clé ou sans newsletter_list_id ; 201 sans polluer contacts_list_id', async () => {
  resetUsersAndSettings();

  // Sans clé Brevo -> 503
  const rNoBrevo = await dispatch(newsletterRouter, {
    method: 'POST', url: '/newsletter/subscribe',
    body: { email: 'visiteur1@exemple.test', consent: true },
  });
  assert.equal(rNoBrevo.status, 503);
  assert.equal(rNoBrevo.body.error, 'NEWSLETTER_INDISPONIBLE');

  // Clé Brevo OK mais newsletter_list_id null -> 503
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 2, newsletter_list_id: null });
  const rNoList = await dispatch(newsletterRouter, {
    method: 'POST', url: '/newsletter/subscribe',
    body: { email: 'visiteur2@exemple.test', consent: true },
  });
  assert.equal(rNoList.status, 503);
  assert.equal(rNoList.body.error, 'NEWSLETTER_INDISPONIBLE');

  // Liste newsletter configurée -> 201 et uniquement newsletterListId
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 2, newsletter_list_id: 8 });
  const f = stubFetch();
  try {
    const rOk = await dispatch(newsletterRouter, {
      method: 'POST', url: '/newsletter/subscribe',
      body: { email: 'visiteur3@exemple.test', first_name: 'Clara', consent: true },
    });
    assert.equal(rOk.status, 201);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].body.listIds, [8]);
    assert.deepEqual(f.calls[0].body.attributes, { PRENOM: 'Clara', NOM: '' });
  } finally {
    f.restore();
  }
});

test('POST /api/auth/register déclenche syncUser (best-effort, même si Brevo échoue)', async () => {
  resetUsersAndSettings();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 2, newsletter_list_id: 5 });

  const f = stubFetch((rec) => {
    if (rec.url.endsWith('/contacts')) {
      return { ok: false, status: 500, statusText: 'Err', text: async () => JSON.stringify({ message: 'Brevo down' }) };
    }
    return { ok: true, status: 201, statusText: 'Created', text: async () => '{}' };
  });
  try {
    const r = await dispatch(authRouter, {
      method: 'POST',
      url: '/register',
      body: {
        email: 'nouveau@exemple.test',
        first_name: 'Camille',
        last_name: 'Bernard',
        phone: '0611223344',
        password: 'UnMotDePasseTresSolide!2026',
        cgu_accepted: true,
        notify_marketing: false,
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.email, 'nouveau@exemple.test');
    await waitBackground();
    const contactCall = f.calls.find((c) => c.url === 'https://api.brevo.com/v3/contacts');
    assert.ok(contactCall, 'syncUser a bien tenté de créer le contact dans Brevo');
    assert.equal(contactCall.body.email, 'nouveau@exemple.test');
    assert.deepEqual(contactCall.body.attributes, { PRENOM: 'Camille', NOM: 'Bernard' });
    assert.deepEqual(contactCall.body.listIds, [2]);
  } finally {
    f.restore();
  }
});

test('admin GET /members, GET /members/:id exposent notify_marketing et notify_booking ; POST/PUT /users déclenchent syncUser', async () => {
  resetUsersAndSettings();
  const adminId = insertUser({ email: 'admin@exemple.test', first: 'Admin', last: 'Chef', role: 'admin', notifyMarketing: 0, notifyBooking: 1 });
  const m1Id = insertUser({ email: 'm1@exemple.test', first: 'Alice', last: 'OptOut', role: 'member', notifyMarketing: 0, notifyBooking: 0 });
  const admin = { id: adminId, role: 'admin', email: 'admin@exemple.test' };

  const listRes = await dispatch(adminRouter, { method: 'GET', url: '/members', user: admin });
  assert.equal(listRes.status, 200);
  const m1Row = listRes.body.members.find((m) => m.id === m1Id);
  assert.equal(m1Row.notify_marketing, false);
  assert.equal(m1Row.notify_booking, false);
  const admRow = listRes.body.members.find((m) => m.id === adminId);
  assert.equal(admRow.notify_marketing, false);
  assert.equal(admRow.notify_booking, true);

  const detailRes = await dispatch(adminRouter, { method: 'GET', url: `/members/${m1Id}`, user: admin });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.body.member.notify_marketing, false);
  assert.equal(detailRes.body.member.notify_booking, false);

  // POST /users et PUT /users/:id déclenchent la synchro Brevo best-effort
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 2, newsletter_list_id: 5 });
  const f = stubFetch();
  try {
    const created = await dispatch(adminRouter, {
      method: 'POST',
      url: '/users',
      user: admin,
      body: { first_name: 'Léo', last_name: 'Vidal', email: 'leo@exemple.test', phone: '0655443322', role: 'member' },
    });
    assert.equal(created.status, 201);
    await waitBackground();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.email, 'leo@exemple.test');
    assert.deepEqual(f.calls[0].body.listIds, [2, 5]);

    const updated = await dispatch(adminRouter, {
      method: 'PUT',
      url: `/users/${created.body.user.id}`,
      user: admin,
      body: { first_name: 'Léonard', last_name: 'Vidal', email: 'leo2@exemple.test', phone: '0655443322', role: 'member' },
    });
    assert.equal(updated.status, 200);
    await waitBackground();
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].body.email, 'leo2@exemple.test');
    assert.deepEqual(f.calls[1].body.attributes, { PRENOM: 'Léonard', NOM: 'Vidal' });
  } finally {
    f.restore();
  }
});

test('PUT /api/admin/users/:id met à jour notify_marketing et notify_booking en base et déclenche la synchro Brevo (opt-out et opt-in)', async () => {
  resetUsersAndSettings();
  settings.setBrevo({ api_key: 'xkeysib-test', contacts_list_id: 2, newsletter_list_id: 5 });

  const adminId = insertUser({ email: 'admin@exemple.test', first: 'Admin', last: 'Chef', role: 'admin', notifyMarketing: 0, notifyBooking: 1 });
  const memberId = insertUser({ email: 'claire@exemple.test', first: 'Claire', last: 'Martin', role: 'member', notifyMarketing: 1, notifyBooking: 1 });
  const admin = { id: adminId, role: 'admin', email: 'admin@exemple.test' };

  const selectPrefs = db.prepare(`SELECT notify_booking, notify_marketing FROM users WHERE id = ?`);

  const f = stubFetch();
  try {
    // 1. Opt-out via booléens : conserve le contact dans contacts_list_id (2) mais retire de newsletter_list_id (5).
    const optOutRes = await dispatch(adminRouter, {
      method: 'PUT',
      url: `/users/${memberId}`,
      user: admin,
      body: { notify_marketing: false, notify_booking: false },
    });
    assert.equal(optOutRes.status, 200);
    assert.equal(optOutRes.body.user.notify_marketing, false);
    assert.equal(optOutRes.body.user.notify_booking, false);
    assert.deepEqual(selectPrefs.get(memberId), { notify_booking: 0, notify_marketing: 0 });

    await waitBackground();
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[0].url, 'https://api.brevo.com/v3/contacts');
    assert.equal(f.calls[0].body.email, 'claire@exemple.test');
    assert.deepEqual(f.calls[0].body.listIds, [2]);
    assert.equal(f.calls[1].url, 'https://api.brevo.com/v3/contacts/lists/5/contacts/remove');
    assert.deepEqual(f.calls[1].body, { emails: ['claire@exemple.test'] });

    // 2. Champs absents (undefined) : les préférences existantes (0/0) sont préservées.
    const preserveRes = await dispatch(adminRouter, {
      method: 'PUT',
      url: `/users/${memberId}`,
      user: admin,
      body: { first_name: 'Clairette' },
    });
    assert.equal(preserveRes.status, 200);
    assert.equal(preserveRes.body.user.notify_marketing, false);
    assert.equal(preserveRes.body.user.notify_booking, false);
    assert.deepEqual(selectPrefs.get(memberId), { notify_booking: 0, notify_marketing: 0 });

    await waitBackground();
    assert.equal(f.calls.length, 4);
    assert.deepEqual(f.calls[2].body.attributes, { PRENOM: 'Clairette', NOM: 'Martin' });
    assert.deepEqual(f.calls[2].body.listIds, [2]);
    assert.equal(f.calls[3].url, 'https://api.brevo.com/v3/contacts/lists/5/contacts/remove');

    // 3. Opt-in via booléens : ré-ajoute dans newsletter_list_id (5) en plus de contacts_list_id (2).
    const optInRes = await dispatch(adminRouter, {
      method: 'PUT',
      url: `/users/${memberId}`,
      user: admin,
      body: { notify_marketing: true, notify_booking: true },
    });
    assert.equal(optInRes.status, 200);
    assert.equal(optInRes.body.user.notify_marketing, true);
    assert.equal(optInRes.body.user.notify_booking, true);
    assert.deepEqual(selectPrefs.get(memberId), { notify_booking: 1, notify_marketing: 1 });

    await waitBackground();
    assert.equal(f.calls.length, 5);
    assert.equal(f.calls[4].url, 'https://api.brevo.com/v3/contacts');
    assert.equal(f.calls[4].body.email, 'claire@exemple.test');
    assert.deepEqual(f.calls[4].body.listIds, [2, 5]);

    // 4. Support des valeurs entières 0 / 1 (opt-out avec 0 puis opt-in avec 1).
    const zeroRes = await dispatch(adminRouter, {
      method: 'PUT',
      url: `/users/${memberId}`,
      user: admin,
      body: { notify_marketing: 0, notify_booking: 0 },
    });
    assert.equal(zeroRes.status, 200);
    assert.equal(zeroRes.body.user.notify_marketing, false);
    assert.equal(zeroRes.body.user.notify_booking, false);
    assert.deepEqual(selectPrefs.get(memberId), { notify_booking: 0, notify_marketing: 0 });

    await waitBackground();
    assert.equal(f.calls.length, 7);
    assert.deepEqual(f.calls[5].body.listIds, [2]);
    assert.equal(f.calls[6].url, 'https://api.brevo.com/v3/contacts/lists/5/contacts/remove');

    const oneRes = await dispatch(adminRouter, {
      method: 'PUT',
      url: `/users/${memberId}`,
      user: admin,
      body: { notify_marketing: 1, notify_booking: 1 },
    });
    assert.equal(oneRes.status, 200);
    assert.equal(oneRes.body.user.notify_marketing, true);
    assert.equal(oneRes.body.user.notify_booking, true);
    assert.deepEqual(selectPrefs.get(memberId), { notify_booking: 1, notify_marketing: 1 });

    await waitBackground();
    assert.equal(f.calls.length, 8);
    assert.deepEqual(f.calls[7].body.listIds, [2, 5]);
  } finally {
    f.restore();
  }
});
