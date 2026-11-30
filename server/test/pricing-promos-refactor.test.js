// Tests complets de la refonte tarification, abonnements gracieux et codes promo internes.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-pricing-refactor-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SCRYPT_N = '16384';
process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';

// Mock Stripe minimal pour capturer les appels createBookingCheckoutSession
let lastStripeSessionParams = null;
const { register } = await import('node:module');
const hooks = `export async function resolve(spec, ctx, next) {
  if (spec === 'stripe') {
    return {
      url: 'data:text/javascript,' + encodeURIComponent(\`
        export default class Stripe {
          constructor() {
            this.checkout = {
              sessions: {
                create: async (params) => {
                  globalThis.__LAST_STRIPE_SESSION_PARAMS = params;
                  return { id: 'cs_test_' + Math.random().toString(36).slice(2, 10), url: 'https://checkout.stripe.test/pay' };
                },
                expire: async () => ({}),
              }
            };
          }
        }
      \`),
      shortCircuit: true,
    };
  }
  return next(spec, ctx);
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

const { db } = await import('../src/db.js');
const { setSetting } = await import('../src/lib/settings.js');
const { adminRouter } = await import('../src/routes/admin.js');
const { cartRouter } = await import('../src/routes/cart.js');
const {
  adminGrantSubscription,
  applySubscriptionUpdate,
  applySubscriptionDeleted,
  applyInvoicePaid,
  getSubscriptionSummary,
} = await import('../src/lib/subscriptions.js');
const {
  createPromo,
  listPromos,
  updatePromo,
  deletePromo,
} = await import('../src/lib/promos.js');
const { calculateBookingPrice } = await import('../src/lib/pricing.js');
const { addHold, previewPromo, startBookingCheckout } = await import('../src/lib/cart.js');
const { fulfillOrder } = await import('../src/lib/orders.js');
const { parisLocalToUtcIso } = await import('../src/lib/time.js');

// Active Stripe (clé factice) pour tester la création de session Checkout
setSetting('stripe', {
  enabled: true,
  secret_key: 'sk_test_dummy',
  webhook_secret: 'whsec_dummy',
});

// Création des comptes & espaces de test
const adminId = Number(db.prepare(
  `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
   VALUES ('admin@refactor.test', 'Admin Refactor', 'Admin', 'Refactor', '0600000001', 'h', 'admin', 1)`
).run().lastInsertRowid);

const memberId = Number(db.prepare(
  `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, stripe_customer_id)
   VALUES ('member@refactor.test', 'Membre Refactor', 'Membre', 'Refactor', '0600000002', 'h', 'member', 1, 'cus_legacy_123')`
).run().lastInsertRowid);

const openSpaceId = Number(db.prepare(
  `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, position, active)
   VALUES ('Open Space Test', 'zone', 'OPEN_SPACE', 1, 10, 0, 1, 1, 1)`
).run().lastInsertRowid);

const meetingRoomId = Number(db.prepare(
  `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, position, active)
   VALUES ('Salle Réunion Test', 'room', 'MEETING_ROOM', 1, 6, 1, 1, 2, 1)`
).run().lastInsertRowid);

const privateOfficeId = Number(db.prepare(
  `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, price_half_day_cents, price_day_cents, position, active)
   VALUES ('Bureau Privé Test', 'room', 'PRIVATE_OFFICE', 1, 2, 1, 1, 3500, 6000, 3, 1)`
).run().lastInsertRowid);

// Serveur Express minimal pour tester les routes admin & cart
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const uid = Number(req.headers['x-test-uid']);
  if (uid === adminId) req.user = { id: adminId, role: 'admin', email: 'admin@refactor.test' };
  else if (uid === memberId) req.user = { id: memberId, role: 'member', email: 'member@refactor.test' };
  next();
});
app.use('/api/admin', adminRouter);
app.use('/api', cartRouter);

async function withServer(fn) {
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srv.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

test('Abonnement gracieux admin : protégé des webhooks Stripe et quota réinitialisé mensuellement', () => {
  adminGrantSubscription(memberId, { tier: 'ESSENTIEL', note: 'Offert VIP' });
  // Simule une consommation de 5 jours il y a 35 jours
  const pastStart = new Date(Date.now() - 35 * 86400_000).toISOString();
  db.prepare(`UPDATE users SET current_period_start = ?, open_space_quota_used = 5 WHERE id = ?`).run(pastStart, memberId);

  // Webhooks Stripe tardifs sur le customer_id : ne doivent JAMAIS écraser l'abo admin
  const rUpd = applySubscriptionUpdate({ id: 'sub_old', customer: 'cus_legacy_123', status: 'canceled', metadata: { user_id: String(memberId) } });
  assert.equal(rUpd.skippedAdmin, true);
  const rDel = applySubscriptionDeleted({ id: 'sub_old', customer: 'cus_legacy_123', metadata: { user_id: String(memberId) } });
  assert.equal(rDel.skippedAdmin, true);
  const rInv = applyInvoicePaid({ customer: 'cus_legacy_123', subscription: 'sub_old' });
  assert.equal(rInv.skippedAdmin, true);

  // Vérifie que l'abo est toujours actif en admin et que le quota a été réinitialisé sur le nouveau mois
  const summary = getSubscriptionSummary(memberId);
  assert.equal(summary.tier, 'ESSENTIEL');
  assert.equal(summary.status, 'active');
  assert.equal(summary.source, 'admin');
  assert.equal(summary.quota_used, 0);
});

test('CRUD admin /api/admin/promos + validation granulaire', async () => {
  await withServer(async (base) => {
    // Création
    const createRes = await fetch(`${base}/api/admin/promos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-uid': String(adminId) },
      body: JSON.stringify({
        code: 'bureaux20',
        discount_type: 'percentage',
        discount_value: 20,
        applicable_spaces: ['private_office'],
        applicable_durations: ['full_day'],
        stackable_with_subscription: false,
        max_total_uses: 10,
        max_uses_per_user: 1,
        is_active: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const { promo } = await createRes.json();
    assert.equal(promo.code, 'BUREAUX20');
    assert.deepEqual(promo.applicable_spaces, ['private_office']);
    assert.deepEqual(promo.applicable_durations, ['full_day']);

    // Liste
    const listRes = await fetch(`${base}/api/admin/promos`, {
      headers: { 'x-test-uid': String(adminId) },
    });
    assert.equal(listRes.status, 200);
    const { promos } = await listRes.json();
    assert.equal(promos.some((p) => p.id === promo.id), true);

    // Mise à jour
    const patchRes = await fetch(`${base}/api/admin/promos/${promo.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-test-uid': String(adminId) },
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.promo.is_active, false);

    // Suppression
    const delRes = await fetch(`${base}/api/admin/promos/${promo.id}`, {
      method: 'DELETE',
      headers: { 'x-test-uid': String(adminId) },
    });
    assert.equal(delRes.status, 200);
  });
});

test('PricingEngine calculateBookingPrice : Confort -50% + non-cumul promo vs cumul promo', () => {
  adminGrantSubscription(memberId, { tier: 'CONFORT', note: 'Test Confort' });

  const nonStackPromo = createPromo({
    code: 'NOCUMUL',
    discount_type: 'percentage',
    discount_value: 20,
    applicable_spaces: ['meeting_room'],
    stackable_with_subscription: false,
  });
  const stackPromo = createPromo({
    code: 'CUMUL10',
    discount_type: 'fixed_amount',
    discount_value: 500, // 5 €
    applicable_spaces: ['meeting_room'],
    stackable_with_subscription: true,
  });
  const officeOnlyPromo = createPromo({
    code: 'BUREAUJOUR',
    discount_type: 'fixed_amount',
    discount_value: 1500, // 15 €
    applicable_spaces: ['private_office'],
    applicable_durations: ['full_day'],
  });

  // Créneau journée salle de réunion (50 € de base -> 25 € avec Confort -50%)
  const startIso = parisLocalToUtcIso(2027, 3, 10, 510); // 08:30 Paris (mercredi)
  const endIso = parisLocalToUtcIso(2027, 3, 10, 1170);  // 19:30 Paris
  const halfEndIso = parisLocalToUtcIso(2027, 3, 10, 840); // 14:00 Paris
  const meetingSpace = db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(meetingRoomId);
  const officeSpace = db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(privateOfficeId);

  // Code non cumulable refusé avec message explicite
  assert.throws(
    () => calculateBookingPrice({
      userId: memberId, space: meetingSpace, duration: 'full_day', startIso, endIso, promoCode: 'NOCUMUL',
    }),
    (err) => err.code === 'PROMO_NON_CUMULABLE',
  );

  // Code cumulable accepté sur les 25 € restants
  const resCumul = calculateBookingPrice({
    userId: memberId, space: meetingSpace, duration: 'full_day', startIso, endIso, promoCode: 'CUMUL10',
  });
  assert.equal(resCumul.basePrice, 5000);
  assert.equal(resCumul.subscriberDiscount, 2500);
  assert.equal(resCumul.promoDiscount, 500);
  assert.equal(resCumul.finalAmount, 2000);

  // Code restreint au bureau privé à la journée : refusé sur demi-journée avec message explicite
  assert.throws(
    () => calculateBookingPrice({
      userId: memberId, space: officeSpace, duration: 'half_day',
      startIso, endIso: halfEndIso, promoCode: 'BUREAUJOUR',
    }),
    (err) => err.code === 'PROMO_NON_APPLICABLE' && /Bureau privé/i.test(err.details || err.message),
  );

  // Accepté sur bureau privé à la journée (60 € - 15 € = 45 €)
  const resOffice = calculateBookingPrice({
    userId: memberId, space: officeSpace, duration: 'full_day', startIso, endIso, promoCode: 'BUREAUJOUR',
  });
  assert.equal(resOffice.basePrice, 6000);
  assert.equal(resOffice.subscriberDiscount, 0);
  assert.equal(resOffice.promoDiscount, 1500);
  assert.equal(resOffice.finalAmount, 4500);

  deletePromo(nonStackPromo.id);
  deletePromo(stackPromo.id);
  deletePromo(officeOnlyPromo.id);
});

test('Tunnel encaissement : 0 € direct sans Stripe vs > 0 € Checkout net + promo_code_usages', async () => {
  // Remettre le membre sans abonnement pour tester un paiement ponctuel pur
  db.prepare(`UPDATE users SET subscription_tier = 'NONE', subscription_status = 'none', subscription_source = 'none' WHERE id = ?`).run(memberId);

  const freePromo = createPromo({
    code: 'OFFERT100',
    discount_type: 'percentage',
    discount_value: 100,
    applicable_spaces: ['private_office'],
    max_uses_per_user: 1,
  });

  // 1. Panier ramené à 0 € -> confirmation directe sans Stripe
  addHold(memberId, privateOfficeId, parisLocalToUtcIso(2027, 4, 5, 510), parisLocalToUtcIso(2027, 4, 5, 1170), 1, { tarifType: 'journee' });
  const prev = await previewPromo(memberId, 'OFFERT100');
  assert.equal(prev.new_total_cents, 0);

  globalThis.__LAST_STRIPE_SESSION_PARAMS = null;
  const freeCheckout = await startBookingCheckout(memberId, 'http://localhost:5173', { promoCode: 'OFFERT100' });
  assert.equal(freeCheckout.free, true);
  assert.equal(freeCheckout.count, 1);
  assert.equal(globalThis.__LAST_STRIPE_SESSION_PARAMS, null); // Stripe jamais appelé

  // 2ème utilisation par le même utilisateur bloquée par max_uses_per_user = 1
  addHold(memberId, privateOfficeId, parisLocalToUtcIso(2027, 4, 6, 510), parisLocalToUtcIso(2027, 4, 6, 1170), 1, { tarifType: 'journee' });
  await assert.rejects(
    () => previewPromo(memberId, 'OFFERT100'),
    (err) => err.code === 'PROMO_DEJA_UTILISE',
  );

  // 2. Panier avec remise partielle -> Stripe Checkout avec price_data net + fulfillOrder
  const partialPromo = createPromo({
    code: 'MOINS10',
    discount_type: 'fixed_amount',
    discount_value: 1000, // 10 €
    applicable_spaces: ['private_office'],
  });
  const checkoutRes = await startBookingCheckout(memberId, 'http://localhost:5173', { promoCode: 'MOINS10' });
  assert.ok(checkoutRes.url);
  const stripeParams = globalThis.__LAST_STRIPE_SESSION_PARAMS;
  assert.ok(stripeParams);
  assert.equal(stripeParams.discounts, undefined); // Aucun coupon Stripe envoyé
  assert.equal(stripeParams.allow_promotion_codes, undefined);
  assert.equal(stripeParams.line_items[0].price_data.unit_amount, 5000); // 60 € - 10 € = 50 € net
  assert.equal(stripeParams.metadata.promo_code_id, String(partialPromo.id));
  assert.equal(stripeParams.metadata.discount_applied, '1000');

  // Récupère la session_id créée dans reservation_orders et simule le webhook fulfillOrder
  const order = db.prepare(`SELECT * FROM reservation_orders WHERE user_id = ? ORDER BY id DESC LIMIT 1`).get(memberId);
  const ful = fulfillOrder(order.session_id, 'pi_test_net_1', 5000);
  assert.equal(ful.created.length, 1);

  const usage = db.prepare(`SELECT * FROM promo_code_usages WHERE promo_code_id = ? AND user_id = ?`).get(partialPromo.id, memberId);
  assert.ok(usage);
  assert.equal(usage.discount_applied, 1000);

  const listAfter = listPromos();
  const updatedPartial = listAfter.find((p) => p.id === partialPromo.id);
  assert.equal(updatedPartial.used_count, 1);

  deletePromo(freePromo.id);
  deletePromo(partialPromo.id);
});
