// Tests de resolveCheckoutBaseUrl : conservation de l'origine www vs apex
// et protection stricte contre l'injection d'en-tête Host.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-stripe-baseurl-'));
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

const { config } = await import('../src/config.js');
const { resolveCheckoutBaseUrl } = await import('../src/lib/stripe.js');

test.after(() => { fs.rmSync(TMP_DIR, { recursive: true, force: true }); });

const fakeReq = (host, protocol = 'https') => ({
  protocol,
  get: (h) => (String(h).toLowerCase() === 'host' ? host : undefined),
});

test('resolveCheckoutBaseUrl aligne www vs apex sur le Host entrant quand publicBaseUrl est défini', () => {
  const prev = config.publicBaseUrl;
  try {
    config.publicBaseUrl = 'https://cazalia.fr';
    assert.equal(resolveCheckoutBaseUrl(fakeReq('cazalia.fr')), 'https://cazalia.fr');
    assert.equal(resolveCheckoutBaseUrl(fakeReq('www.cazalia.fr')), 'https://www.cazalia.fr');
    assert.equal(resolveCheckoutBaseUrl(fakeReq('WWW.CAZALIA.FR', 'http')), 'https://www.cazalia.fr');

    config.publicBaseUrl = 'https://www.cazalia.fr';
    assert.equal(resolveCheckoutBaseUrl(fakeReq('cazalia.fr')), 'https://cazalia.fr');
    assert.equal(resolveCheckoutBaseUrl(fakeReq('www.cazalia.fr')), 'https://www.cazalia.fr');
  } finally {
    config.publicBaseUrl = prev;
  }
});

test('resolveCheckoutBaseUrl rejette tout Host étranger ou malveillant (anti-injection Host)', () => {
  const prev = config.publicBaseUrl;
  try {
    config.publicBaseUrl = 'https://cazalia.fr';
    for (const badHost of [
      'evil.com',
      'sub.cazalia.fr',
      'cazalia.fr.evil.com',
      'www.cazalia.fr:8080',
      'cazalia.fr@evil.com',
      'cazalia.fr/path',
      'www.cazalia.fr?x=1',
      '',
    ]) {
      assert.equal(resolveCheckoutBaseUrl(fakeReq(badHost)), 'https://cazalia.fr', `Host rejeté: ${badHost}`);
    }
  } finally {
    config.publicBaseUrl = prev;
  }
});

test('resolveCheckoutBaseUrl utilise l’origine de la requête si publicBaseUrl est absent', () => {
  const prev = config.publicBaseUrl;
  try {
    config.publicBaseUrl = null;
    assert.equal(resolveCheckoutBaseUrl(fakeReq('localhost:3000', 'http')), 'http://localhost:3000');
  } finally {
    config.publicBaseUrl = prev;
  }
});
