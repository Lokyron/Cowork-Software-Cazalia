// Changement de formule d'abonnement : priorité du priceId dans tierOfSubscription,
// gardes de previewPlanChange / changePlan / cancelPendingDowngrade, routes HTTP,
// et nettoyage de subscription_pending_tier / subscription_pending_at au webhook.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-sub-change-'));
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
const { publicUser } = await import('../src/lib/users.js');
const { subscriptionsRouter } = await import('../src/routes/subscriptions.js');
const {
  TIER_RANK,
  tierOfSubscription,
  previewPlanChange,
  changePlan,
  cancelPendingDowngrade,
  applySubscriptionActive,
  applySubscriptionUpdate,
  adminGrantSubscription,
  adminRevokeSubscription,
  getSubscriptionSummary,
} = await import('../src/lib/subscriptions.js');

// Configure les Price IDs Stripe en base pour tester tierOfSubscription.
db.prepare(`INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('stripe', ?, datetime('now'))`).run(
  JSON.stringify({
    subscription_prices: {
      ESSENTIEL: 'price_essentiel_test',
      CONFORT: 'price_confort_test',
      PREMIUM: 'price_premium_test',
    },
  })
);

const userId = Number(
  db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES ('membre@test.local', 'Membre Test', 'Membre', 'Test', '0600000001', 'h', 'member', 1)`
  ).run().lastInsertRowid
);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const uid = Number(req.headers['x-test-uid']);
  if (uid === userId) req.user = { id: userId, role: 'member', email: 'membre@test.local' };
  next();
});
app.use('/api', subscriptionsRouter);

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

test('TIER_RANK ordonne correctement les formules', () => {
  assert.deepEqual(TIER_RANK, { NONE: 0, ESSENTIEL: 1, CONFORT: 2, PREMIUM: 3 });
});

test('tierOfSubscription donne priorité au priceId avant metadata.tier', () => {
  const sub = {
    metadata: { tier: 'ESSENTIEL' },
    items: { data: [{ price: { id: 'price_confort_test' } }] },
  };
  assert.equal(tierOfSubscription(sub), 'CONFORT');

  const fallbackSub = {
    metadata: { tier: 'PREMIUM' },
    items: { data: [{ price: { id: 'price_inconnu' } }] },
  };
  assert.equal(tierOfSubscription(fallbackSub), 'PREMIUM');

  const emptySub = { metadata: {}, items: { data: [] } };
  assert.equal(tierOfSubscription(emptySub), null);
});

test('gardes previewPlanChange & changePlan : tier invalide, non abonné, abonnement offert admin', async () => {
  await assert.rejects(() => previewPlanChange(userId, 'VIP'), { code: 'TIER_INVALIDE' });
  await assert.rejects(() => changePlan(userId, 'VIP'), { code: 'TIER_INVALIDE' });
  await assert.rejects(() => previewPlanChange(999999, 'CONFORT'), { code: 'UTILISATEUR_INTROUVABLE' });

  // Non abonné
  await assert.rejects(() => previewPlanChange(userId, 'CONFORT'), { code: 'AUCUN_ABONNEMENT' });
  await assert.rejects(() => changePlan(userId, 'CONFORT'), { code: 'AUCUN_ABONNEMENT' });

  const rNoSub = await fetch(`${base}/api/subscriptions/preview-change?tier=CONFORT`, {
    headers: { 'x-test-uid': String(userId) },
  });
  assert.equal(rNoSub.status, 409);
  assert.equal((await rNoSub.json()).error, 'AUCUN_ABONNEMENT');

  // Abonnement offert par l'admin
  adminGrantSubscription(userId, { tier: 'ESSENTIEL', note: 'Offert' });
  await assert.rejects(() => previewPlanChange(userId, 'CONFORT'), { code: 'ABONNEMENT_ADMIN' });
  await assert.rejects(() => changePlan(userId, 'CONFORT'), { code: 'ABONNEMENT_ADMIN' });

  const rAdminSub = await fetch(`${base}/api/subscriptions/change`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(userId) },
    body: JSON.stringify({ tier: 'CONFORT' }),
  });
  assert.equal(rAdminSub.status, 409);
  assert.equal((await rAdminSub.json()).error, 'ABONNEMENT_ADMIN');

  adminRevokeSubscription(userId);
});

test('gardes previewPlanChange & changePlan : rejet même formule sur abonnement Stripe actif', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  applySubscriptionActive({
    id: 'sub_plan_change_1',
    customer: 'cus_plan_change_1',
    status: 'active',
    current_period_start: nowSec,
    current_period_end: nowSec + 30 * 86400,
    metadata: { user_id: String(userId), tier: 'CONFORT' },
    items: { data: [{ id: 'si_1', price: { id: 'price_confort_test' } }] },
  });

  await assert.rejects(() => previewPlanChange(userId, 'CONFORT'), { code: 'MEME_FORMULE' });
  await assert.rejects(() => changePlan(userId, 'CONFORT'), { code: 'MEME_FORMULE' });

  const rSame = await fetch(`${base}/api/subscriptions/change`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-uid': String(userId) },
    body: JSON.stringify({ tier: 'CONFORT' }),
  });
  assert.equal(rSame.status, 400);
  assert.equal((await rSame.json()).error, 'MEME_FORMULE');

  // Aucun changement programmé -> DELETE /api/subscriptions/pending-change renvoie 409
  await assert.rejects(() => cancelPendingDowngrade(userId), { code: 'AUCUN_CHANGEMENT_PROGRAMME' });
  const rDel = await fetch(`${base}/api/subscriptions/pending-change`, {
    method: 'DELETE',
    headers: { 'x-test-uid': String(userId) },
  });
  assert.equal(rDel.status, 409);
  assert.equal((await rDel.json()).error, 'AUCUN_CHANGEMENT_PROGRAMME');
});

test('applySubscriptionUpdate efface pending_tier et pending_at quand le nouveau tier correspond', () => {
  const pendingAt = new Date(Date.now() + 15 * 86400 * 1000).toISOString();
  db.prepare(`UPDATE users SET subscription_pending_tier = ?, subscription_pending_at = ? WHERE id = ?`)
    .run('ESSENTIEL', pendingAt, userId);

  const rowBefore = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  const pubBefore = publicUser(rowBefore);
  assert.equal(pubBefore.subscription_pending_tier, 'ESSENTIEL');
  assert.equal(pubBefore.subscription_pending_at, pendingAt);
  assert.equal(getSubscriptionSummary(userId).pending_tier, 'ESSENTIEL');

  const nowSec = Math.floor(Date.now() / 1000);
  // Mise à jour intermédiaire sur CONFORT : le pending_tier ESSENTIEL reste conservé
  applySubscriptionUpdate({
    id: 'sub_plan_change_1',
    customer: 'cus_plan_change_1',
    status: 'active',
    current_period_start: nowSec,
    current_period_end: nowSec + 30 * 86400,
    metadata: { user_id: String(userId), tier: 'CONFORT' },
    items: { data: [{ id: 'si_1', price: { id: 'price_confort_test' } }] },
  });
  assert.equal(getSubscriptionSummary(userId).pending_tier, 'ESSENTIEL');

  // Passage effectif à ESSENTIEL : le pending_tier et pending_at sont effacés
  applySubscriptionUpdate({
    id: 'sub_plan_change_1',
    customer: 'cus_plan_change_1',
    status: 'active',
    current_period_start: nowSec + 30 * 86400,
    current_period_end: nowSec + 60 * 86400,
    metadata: { user_id: String(userId), tier: 'ESSENTIEL' },
    items: { data: [{ id: 'si_1', price: { id: 'price_essentiel_test' } }] },
  });
  const summaryAfter = getSubscriptionSummary(userId);
  assert.equal(summaryAfter.tier, 'ESSENTIEL');
  assert.equal(summaryAfter.pending_tier, null);
  assert.equal(summaryAfter.pending_at, null);

  const pubAfter = publicUser(db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId));
  assert.equal(pubAfter.subscription_pending_tier, null);
  assert.equal(pubAfter.subscription_pending_at, null);
});
