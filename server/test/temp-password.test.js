import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';

const TMP_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-temp-pw-')), 'test.db');
process.env.DB_PATH = TMP_DB;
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
const { config } = await import('../src/config.js');
const { verifyPassword, createSession, resolveSession } = await import('../src/auth.js');
const {
  assertStrongPassword,
  generateRandomPassword,
  forcePasswordChange,
} = await import('../src/lib/passwords.js');
const { adminCreateUser } = await import('../src/lib/users.js');
const {
  templateExists,
  previewAdminWelcomeEmail,
  sendAdminWelcomeEmail,
  previewForcePasswordChangeEmail,
  sendForcePasswordChangeEmail,
} = await import('../src/lib/mailer.js');
const { attachUser, requireAuth, requirePasswordChanged } = await import('../src/middleware.js');
const { adminRouter } = await import('../src/routes/admin.js');

test.after(() => {
  fs.rmSync(path.dirname(TMP_DB), { recursive: true, force: true });
});

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

test('generateRandomPassword produit un mot de passe fort et varié', () => {
  const seen = new Set();
  for (let i = 0; i < 20; i++) {
    const pw = generateRandomPassword();
    assert.equal(pw.length, 14);
    assert.match(pw, /[A-Z]/);
    assert.match(pw, /[a-z]/);
    assert.match(pw, /[0-9]/);
    assert.match(pw, /[^A-Za-z0-9]/);
    assert.doesNotThrow(() => assertStrongPassword(pw));
    seen.add(pw);
  }
  assert.equal(seen.size, 20);
});

test('adminCreateUser génère un mot de passe temporaire unique par utilisateur et force le changement', () => {
  const r1 = adminCreateUser({
    first_name: 'Alice',
    last_name: 'Martin',
    email: 'alice.temp@test.local',
    phone: '0600000010',
  });
  const r2 = adminCreateUser({
    first_name: 'Bob',
    last_name: 'Durand',
    email: 'bob.temp@test.local',
    phone: '0600000011',
  });

  assert.ok(r1.default_password);
  assert.equal(r1.default_password, r1.temp_password);
  assert.notEqual(r1.default_password, r2.default_password);
  assert.equal(r1.user.must_change_password, true);

  const row1 = db.prepare(`SELECT password_hash, must_change_password FROM users WHERE id = ?`).get(r1.user.id);
  assert.equal(row1.must_change_password, 1);
  assert.notEqual(row1.password_hash, r1.default_password);
  assert.ok(verifyPassword(r1.default_password, row1.password_hash));
  assert.equal(verifyPassword(r2.default_password, row1.password_hash), false);
});

test('forcePasswordChange active must_change_password et révoque toutes les sessions', () => {
  const { user } = adminCreateUser({
    first_name: 'Claire',
    last_name: 'Dupont',
    email: 'claire.force@test.local',
    phone: '0600000012',
  });
  db.prepare(`UPDATE users SET must_change_password = 0 WHERE id = ?`).run(user.id);

  const sid1 = createSession(user.id).id;
  const sid2 = createSession(user.id).id;
  assert.ok(resolveSession(sid1));
  assert.ok(resolveSession(sid2));

  forcePasswordChange(user.id);

  const updated = db.prepare(`SELECT must_change_password FROM users WHERE id = ?`).get(user.id);
  assert.equal(updated.must_change_password, 1);
  assert.equal(resolveSession(sid1), null);
  assert.equal(resolveSession(sid2), null);
  assert.throws(() => forcePasswordChange(999999), /UTILISATEUR_INTROUVABLE/);
});

test('templates admin_welcome et force_password_change + previews + envois', async () => {
  assert.equal(templateExists('admin_welcome'), true);
  assert.equal(templateExists('force_password_change'), true);

  const welcomePreview = previewAdminWelcomeEmail({
    firstName: 'Lucie',
    email: 'lucie@test.local',
    tempPassword: 'Tmp!Password99',
    loginUrl: 'https://cazalia.fr/connexion',
  });
  assert.ok(welcomePreview);
  assert.ok(welcomePreview.subject.includes('Bienvenue'));
  assert.ok(welcomePreview.html.includes('lucie@test.local'));
  assert.ok(welcomePreview.html.includes('Tmp!Password99'));
  assert.ok(welcomePreview.html.includes('https://cazalia.fr/connexion'));
  assert.ok(welcomePreview.text.includes('Tmp!Password99'));

  const forcePreview = previewForcePasswordChangeEmail({
    firstName: 'Lucie',
    loginUrl: 'https://cazalia.fr/connexion',
  });
  assert.ok(forcePreview);
  assert.ok(forcePreview.subject.includes('mot de passe'));
  assert.ok(forcePreview.html.includes('https://cazalia.fr/connexion'));
  assert.ok(forcePreview.text.includes('Lucie'));

  const { user } = adminCreateUser({
    first_name: 'OptOut',
    last_name: 'User',
    email: 'optout@test.local',
    phone: '0600000013',
  });
  db.prepare(`UPDATE users SET notify_booking = 0, notify_marketing = 0 WHERE id = ?`).run(user.id);

  // En environnement de test sans SMTP/Brevo configuré, l'envoi est skippé pour configuration manquante,
  // jamais pour OPT_OUT (car ces deux e-mails sont critiques).
  const resWelcome = await sendAdminWelcomeEmail({
    to: user.email,
    userId: user.id,
    firstName: 'OptOut',
    email: user.email,
    tempPassword: 'Tmp!Password99',
  });
  assert.notEqual(resWelcome.reason, 'OPT_OUT');

  const resForce = await sendForcePasswordChangeEmail({
    to: user.email,
    userId: user.id,
    firstName: 'OptOut',
  });
  assert.notEqual(resForce.reason, 'OPT_OUT');
});

test('requirePasswordChanged bloque les routes API protégées sauf exceptions', () => {
  const blockedRes = fakeRes();
  let nextCalled = false;
  requirePasswordChanged(
    { user: { id: 1, must_change_password: true }, originalUrl: '/api/reservations' },
    blockedRes,
    () => { nextCalled = true; },
  );
  assert.equal(nextCalled, false);
  assert.equal(blockedRes.statusCode, 403);
  assert.equal(blockedRes.body.error, 'MOT_DE_PASSE_A_CHANGER');

  for (const exempt of ['/api/auth/me', '/api/auth/logout', '/api/auth/change-password', '/api/health', '/api/auth/me?foo=1']) {
    const res = fakeRes();
    let passed = false;
    requirePasswordChanged(
      { user: { id: 1, must_change_password: true }, originalUrl: exempt },
      res,
      () => { passed = true; },
    );
    assert.equal(passed, true, `Route exemptée bloquée à tort : ${exempt}`);
  }

  for (const req of [
    { user: null, originalUrl: '/api/spaces' },
    { user: { id: 1, must_change_password: false }, originalUrl: '/api/reservations' },
  ]) {
    const res = fakeRes();
    let passed = false;
    requirePasswordChanged(req, res, () => { passed = true; });
    assert.equal(passed, true);
  }
});

test('routes admin welcome-email et force-password-change', async () => {
  const adminId = Number(
    db.prepare(
      `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, must_change_password)
       VALUES ('admin.routes@test.local', 'Admin Routes', 'Admin', 'Routes', '0600000090', 'h', 'admin', 1, 0)`
    ).run().lastInsertRowid
  );
  const { user: member } = adminCreateUser({
    first_name: 'Marc',
    last_name: 'Leroy',
    email: 'marc.routes@test.local',
    phone: '0600000091',
  });
  db.prepare(`UPDATE users SET must_change_password = 0 WHERE id = ?`).run(member.id);

  const adminSid = createSession(adminId).id;
  const memberSid = createSession(member.id).id;

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(attachUser);
  app.use('/api', requirePasswordChanged);
  app.use('/api/admin', adminRouter);
  app.get('/api/protected-test', requireAuth, (req, res) => res.json({ ok: true, uid: req.user.id }));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const adminCookie = `${config.cookieName}=${adminSid}`;
  const memberCookie = `${config.cookieName}=${memberSid}`;

  try {
    // Non-admin refusé (403)
    const forbidRes = await fetch(`${base}/api/admin/users/${member.id}/welcome-email/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: memberCookie },
      body: JSON.stringify({ temp_password: 'Tmp!Password99' }),
    });
    assert.equal(forbidRes.status, 403);

    // 404 utilisateur introuvable sur les 4 routes
    for (const [ep, body] of [
      ['/api/admin/users/999999/welcome-email/preview', { temp_password: 'Tmp!Password99' }],
      ['/api/admin/users/999999/welcome-email', { temp_password: 'Tmp!Password99' }],
      ['/api/admin/users/999999/force-password-change/preview', {}],
      ['/api/admin/users/999999/force-password-change', {}],
    ]) {
      const r404 = await fetch(`${base}${ep}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify(body),
      });
      assert.equal(r404.status, 404, ep);
      const b404 = await r404.json();
      assert.equal(b404.error, 'UTILISATEUR_INTROUVABLE');
    }

    // 400 MOT_DE_PASSE_REQUIS si temp_password manquant ou vide
    for (const ep of [
      `/api/admin/users/${member.id}/welcome-email/preview`,
      `/api/admin/users/${member.id}/welcome-email`,
    ]) {
      for (const payload of [{}, { temp_password: '' }, { temp_password: '   ' }]) {
        const r400 = await fetch(`${base}${ep}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: adminCookie },
          body: JSON.stringify(payload),
        });
        assert.equal(r400.status, 400, `${ep} ${JSON.stringify(payload)}`);
        const b400 = await r400.json();
        assert.equal(b400.error, 'MOT_DE_PASSE_REQUIS');
      }
    }

    // POST /welcome-email/preview
    const secretTempPw = 'SecretTemp!2026';
    const wpRes = await fetch(`${base}/api/admin/users/${member.id}/welcome-email/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ temp_password: secretTempPw }),
    });
    assert.equal(wpRes.status, 200);
    const wp = await wpRes.json();
    assert.ok(wp.subject.includes('Bienvenue'));
    assert.ok(wp.html.includes(member.email));
    assert.ok(wp.html.includes(secretTempPw));
    assert.ok(wp.html.includes('/login'));
    assert.ok(wp.text.includes(secretTempPw));

    // POST /welcome-email
    const logs = [];
    const origLog = console.log;
    console.log = (...args) => { logs.push(args.join(' ')); };
    let w;
    try {
      const wRes = await fetch(`${base}/api/admin/users/${member.id}/welcome-email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ temp_password: secretTempPw }),
      });
      assert.equal(wRes.status, 200);
      w = await wRes.json();
    } finally {
      console.log = origLog;
    }
    assert.equal(w.ok, true);
    assert.equal(w.email, member.email);
    assert.equal(typeof w.email_sent, 'boolean');
    assert.ok('reason' in w);

    // Vérifie que l'audit log est écrit et ne contient JAMAIS temp_password
    const welcomeAudit = logs.find((l) => l.includes('admin_welcome_email_envoye'));
    assert.ok(welcomeAudit);
    assert.equal(welcomeAudit.includes(secretTempPw), false);

    // POST /force-password-change/preview
    const fpRes = await fetch(`${base}/api/admin/users/${member.id}/force-password-change/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
    });
    assert.equal(fpRes.status, 200);
    const fp = await fpRes.json();
    assert.ok(fp.subject.includes('mot de passe'));
    assert.ok(fp.html.includes('/login'));
    assert.ok(fp.text.includes('Marc'));

    // Vérifie que le membre accède bien à l'API avant force-password-change
    const beforeRes = await fetch(`${base}/api/protected-test`, {
      headers: { cookie: memberCookie },
    });
    assert.equal(beforeRes.status, 200);

    // POST /force-password-change
    const forceLogs = [];
    const origLog2 = console.log;
    console.log = (...args) => { forceLogs.push(args.join(' ')); };
    let f;
    try {
      const fRes = await fetch(`${base}/api/admin/users/${member.id}/force-password-change`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
      });
      assert.equal(fRes.status, 200);
      f = await fRes.json();
    } finally {
      console.log = origLog2;
    }
    assert.equal(f.ok, true);
    assert.equal(f.email, member.email);
    assert.equal(typeof f.email_sent, 'boolean');
    assert.ok('reason' in f);
    assert.equal(f.sessions_revoked, true);

    const forceAudit = forceLogs.find((l) => l.includes('admin_force_password_change'));
    assert.ok(forceAudit);

    // 1) L'ancien cookie de session est révoqué -> 401 NON_AUTHENTIFIE
    const revokedRes = await fetch(`${base}/api/protected-test`, {
      headers: { cookie: memberCookie },
    });
    assert.equal(revokedRes.status, 401);
    assert.equal((await revokedRes.json()).error, 'NON_AUTHENTIFIE');

    // 2) Même avec une nouvelle session, must_change_password bloque les appels API -> 403 MOT_DE_PASSE_A_CHANGER
    const newMemberSid = createSession(member.id).id;
    const blockedRes = await fetch(`${base}/api/protected-test`, {
      headers: { cookie: `${config.cookieName}=${newMemberSid}` },
    });
    assert.equal(blockedRes.status, 403);
    assert.equal((await blockedRes.json()).error, 'MOT_DE_PASSE_A_CHANGER');
  } finally {
    server.close();
  }
});
