import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-oauth-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.APP_SECRET = 'test-oauth-secret-32-bytes-minimum!!';
process.env.SCRYPT_N = '16384';

const { db } = await import('../src/db.js');
const { createSession, resolveSession, verifyPassword } = await import('../src/auth.js');
const {
  generateOAuthSecrets,
  createOAuthStateToken,
  verifyOAuthStateToken,
  upsertGoogleUser,
} = await import('../src/lib/googleOAuth.js');
const { completeOAuthProfile } = await import('../src/lib/users.js');

test.after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('PKCE & signed OAuth state token', () => {
  const { state, codeVerifier, codeChallenge } = generateOAuthSecrets();
  assert.ok(state.length >= 32);
  assert.ok(codeVerifier.length >= 32);
  assert.ok(codeChallenge.length >= 32);

  const token = createOAuthStateToken({ state, codeVerifier, redirectTo: '/reserver' });
  const verified = verifyOAuthStateToken(token);
  assert.deepEqual(verified, { state, codeVerifier, redirectTo: '/reserver' });

  // Open-redirect protection
  const evil = verifyOAuthStateToken(
    createOAuthStateToken({ state, codeVerifier, redirectTo: '//evil.com' })
  );
  assert.equal(evil.redirectTo, '/mon-espace');

  // Tampered token rejected
  assert.equal(verifyOAuthStateToken(`${token}x`), null);
});

test('upsertGoogleUser creates incomplete profile and completeOAuthProfile finalizes it', () => {
  const first = upsertGoogleUser({
    sub: 'google-sub-123',
    email: 'Alice.Dupont@Example.com',
    emailVerified: true,
    firstName: 'Alice',
    lastName: 'Dupont',
    phone: null,
  });
  assert.equal(first.isNew, true);
  assert.equal(first.user.email, 'alice.dupont@example.com');
  assert.equal(first.user.profile_completed, 0);
  assert.equal(first.user.email_verified, 1);
  assert.equal(verifyPassword('any-password', first.user.password_hash), false);

  const session = createSession(first.user.id);
  const resolvedBefore = resolveSession(session.id);
  assert.equal(resolvedBefore.profile_completed, false);
  assert.equal(resolvedBefore.phone, null);
  assert.equal(resolvedBefore.cgu_accepted, false);

  // Missing CGU
  assert.throws(
    () => completeOAuthProfile(first.user.id, { phone: '0601020304', billing_address: '1 rue Test' }),
    (err) => err.code === 'CGU_NON_ACCEPTEES'
  );

  // Missing billing_address / phone
  assert.throws(
    () => completeOAuthProfile(first.user.id, { phone: '', billing_address: '1 rue Test', cgu_accepted: true }),
    (err) => err.code === 'CHAMPS_INVALIDES'
  );

  // Complete profile
  const profile = completeOAuthProfile(first.user.id, {
    phone: '0601020304',
    billing_address: '99 rue du Faubourg Boutonnet, 34090 Montpellier',
    cgu_accepted: true,
  });
  assert.equal(profile.phone, '0601020304');
  assert.equal(profile.billing_address, '99 rue du Faubourg Boutonnet, 34090 Montpellier');

  const resolvedAfter = resolveSession(session.id);
  assert.equal(resolvedAfter.profile_completed, true);
  assert.equal(resolvedAfter.cgu_accepted, true);

  // Subsequent login finds same user
  const second = upsertGoogleUser({
    sub: 'google-sub-123',
    email: 'alice.dupont@example.com',
    emailVerified: true,
    firstName: 'Alice',
    lastName: 'Dupont',
  });
  assert.equal(second.isNew, false);
  assert.equal(second.user.id, first.user.id);
});
