// Abonnements offerts / forcés par l'admin : attribution, durée limite,
// expiration automatique, tarification effective, gardes Stripe et retrait.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-admin-sub-'));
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
const { adminRouter } = await import('../src/routes/admin.js');
const { subscriptionsRouter } = await import('../src/routes/subscriptions.js');
const { effectivePricing, loadPricingUser } = await import('../src/lib/pricing.js');
const {
  adminGrantSubscription,
  adminRevokeSubscription,
  getSubscriptionSummary,
  applySubscriptionActive,
  applySubscriptionDeleted,
} = await import('../src/lib/subscriptions.js');
const { parisLocalToUtcIso } = await import('../src/lib/time.js');

// Création de deux comptes : un admin et un membre.
const adminId = Number(
  db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES ('admin@test.local', 'Admin Test', 'Admin', 'Test', '0600000001', 'h', 'admin', 1)`
  ).run().lastInsertRowid
);
const memberId = Number(
  db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES ('ami@test.local', 'Ami Test', 'Ami', 'Test', '0600000002', 'h', 'member', 1)`
  ).run().lastInsertRowid
);

// Faux middleware d'authentification piloté par en-tête pour tester les routes.
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const uid = Number(req.headers['x-test-uid']);
  if (uid === adminId) req.user = { id: adminId, role: 'admin', email: 'admin@test.local' };
  else if (uid === memberId) req.user = { id: memberId, role: 'member', email: 'ami@test.local' };
  next();
});
app.use('/api/admin', adminRouter);
app.use('/api', subscriptionsRouter);

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

const openSpace = { id: 1, category: 'OPEN_SPACE', exclusive: 0, capacity: 7, online_bookable: 1 };
const meetingRoom = { id: 2, category: 'MEETING_ROOM', exclusive: 1, capacity: 6, online_bookable: 1 };

// Lundi prochain à 08:30–14:00 Paris (forfait demi-journée matin : 510–840 min).
function nextMondayMorning() {
  const d = new Date(Date.now() + 7 * 86_400_000);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return {
    startIso: parisLocalToUtcIso(y, m, day, 510),
    endIso: parisLocalToUtcIso(y, m, day, 840),
  };
}

test('routes admin : refusé pour un non-admin (403)', async () => {
  const r = await fetch(`${base}/api/admin/users/${memberId}/subscription`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(memberId) },
    body: JSON.stringify({ tier: 'CONFORT' }),
  });
  assert.equal(r.status, 403);
});

test('attribution sans limite de durée : accès aux avantages + mention source admin', async () => {
  const r = await fetch(`${base}/api/admin/users/${memberId}/subscription`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(adminId) },
    body: JSON.stringify({ tier: 'CONFORT', expires_at: null, note: 'Ami proche' }),
  });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.subscription.tier, 'CONFORT');
  assert.equal(body.subscription.source, 'admin');
  assert.equal(body.subscription.current_period_end, null);
  assert.equal(body.subscription.note, 'Ami proche');

  // Résumé côté membre
  const meRes = await fetch(`${base}/api/subscriptions/me`, {
    headers: { 'x-test-uid': String(memberId) },
  });
  assert.equal(meRes.status, 200);
  const me = await meRes.json();
  assert.equal(me.tier, 'CONFORT');
  assert.equal(me.status, 'active');
  assert.equal(me.source, 'admin');
  assert.equal(me.current_period_end, null);

  // Tarification effective : Open Space inclus (0 €), salle à -50 %
  const u = loadPricingUser(memberId);
  const { startIso, endIso } = nextMondayMorning();
  const pOs = effectivePricing({ user: u, space: openSpace, startIso, endIso, seats: 1, tarifType: 'demi_journee' });
  assert.equal(pOs.cents, 0);
  assert.equal(pOs.method, 'SUBSCRIPTION_UNLIMITED');

  const pMr = effectivePricing({ user: u, space: meetingRoom, startIso, endIso, seats: 1, tarifType: 'demi_journee' });
  assert.equal(pMr.cents, 1750);
  assert.equal(pMr.discountLabel, '−50 % Confort');

  // Fiche membre admin reflète l'abonnement offert et la note
  const detailRes = await fetch(`${base}/api/admin/members/${memberId}`, {
    headers: { 'x-test-uid': String(adminId) },
  });
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.member.subscription_source, 'admin');
  assert.equal(detail.member.subscription_tier, 'CONFORT');
  assert.equal(detail.member.subscription_admin_note, 'Ami proche');
});

test('attribution avec date d’échéance future + validation date passée / tier invalide', async () => {
  const badTier = await fetch(`${base}/api/admin/users/${memberId}/subscription`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(adminId) },
    body: JSON.stringify({ tier: 'VIP' }),
  });
  assert.equal(badTier.status, 400);
  assert.equal((await badTier.json()).error, 'TIER_INVALIDE');

  const pastDate = await fetch(`${base}/api/admin/users/${memberId}/subscription`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(adminId) },
    body: JSON.stringify({ tier: 'ESSENTIEL', expires_at: '2020-01-01' }),
  });
  assert.equal(pastDate.status, 400);
  assert.equal((await pastDate.json()).error, 'DATE_EXPIRATION_PASSEE');

  const future = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const ok = await fetch(`${base}/api/admin/users/${memberId}/subscription`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(adminId) },
    body: JSON.stringify({ tier: 'ESSENTIEL', expires_at: future, note: 'Concours' }),
  });
  assert.equal(ok.status, 200);
  const b = await ok.json();
  assert.equal(b.subscription.tier, 'ESSENTIEL');
  assert.ok(b.subscription.current_period_end);

  const u = loadPricingUser(memberId);
  const { startIso, endIso } = nextMondayMorning();
  const pOs = effectivePricing({ user: u, space: openSpace, startIso, endIso, seats: 1, tarifType: 'demi_journee' });
  assert.equal(pOs.cents, 0);
  assert.equal(pOs.method, 'SUBSCRIPTION_QUOTA');
  assert.equal(pOs.quotaDays, 0.5);
});

test('échéance dépassée : perte immédiate des avantages et bascule automatique en NONE/canceled', () => {
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  db.prepare(`UPDATE users SET current_period_end = ? WHERE id = ?`).run(pastIso, memberId);

  // Même avant le nettoyage paresseux, effectivePricing refuse l'avantage
  const u = loadPricingUser(memberId);
  const { startIso, endIso } = nextMondayMorning();
  const pOs = effectivePricing({ user: u, space: openSpace, startIso, endIso, seats: 1, tarifType: 'demi_journee' });
  assert.equal(pOs.cents, 1200);
  assert.equal(pOs.method, 'STRIPE_ONE_OFF');

  // getSubscriptionSummary nettoie l'état en base
  const summary = getSubscriptionSummary(memberId);
  assert.equal(summary.tier, 'NONE');
  assert.equal(summary.status, 'canceled');
  assert.equal(summary.source, 'none');
  assert.equal(summary.current_period_end, null);
});

test('retrait manuel par l’admin + protection contre écrasement d’un abonnement Stripe', async () => {
  adminGrantSubscription(memberId, { tier: 'PREMIUM' });
  assert.equal(getSubscriptionSummary(memberId).tier, 'PREMIUM');

  const delRes = await fetch(`${base}/api/admin/users/${memberId}/subscription`, {
    method: 'DELETE',
    headers: { 'x-test-uid': String(adminId) },
  });
  assert.equal(delRes.status, 200);
  assert.equal(getSubscriptionSummary(memberId).tier, 'NONE');
  assert.equal(getSubscriptionSummary(memberId).source, 'none');

  // Simule un abonnement Stripe actif : l'admin ne doit pas pouvoir l'écraser ni le retirer ici
  applySubscriptionActive({
    id: 'sub_test_123',
    customer: 'cus_test_123',
    status: 'active',
    current_period_start: Math.floor(Date.now() / 1000),
    current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400,
    metadata: { user_id: String(memberId), tier: 'CONFORT' },
    items: { data: [{ price: { id: 'price_confort' } }] },
  });
  assert.equal(getSubscriptionSummary(memberId).source, 'stripe');

  assert.throws(() => adminGrantSubscription(memberId, { tier: 'PREMIUM' }), { code: 'ABONNEMENT_STRIPE_ACTIF' });
  assert.throws(() => adminRevokeSubscription(memberId), { code: 'ABONNEMENT_STRIPE_ACTIF' });

  // Nettoyage Stripe
  applySubscriptionDeleted({ id: 'sub_test_123', customer: 'cus_test_123', metadata: { user_id: String(memberId) } });
  assert.equal(getSubscriptionSummary(memberId).source, 'none');
});
