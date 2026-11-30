// E-mails de réservation / annulation : libellés abonnement, promo, offert et
// restitution de quota, plus propagation promo_code/promo_discount_cents sur
// les réservations issues d'une commande.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-mail-sub-promo-'));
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
const {
  reservationPriceLabel,
  reservationPricingRows,
  reservationVars,
  cancellationRefundInfo,
  renderTemplate,
} = await import('../src/lib/mailer.js');
const { createPendingOrder, fulfillOrder } = await import('../src/lib/orders.js');

test.after(() => { fs.rmSync(TMP_DIR, { recursive: true, force: true }); });

const sp = (s) => String(s).replace(/\s/g, ' ');
const baseRes = {
  space_name: 'Open-space',
  start_at: '2027-02-01T07:30:00.000Z',
  end_at: '2027-02-01T18:30:00.000Z',
  voucher_code: '',
  access_pin: '1234',
};

test('reservationPriceLabel & calendar_url : abonnés sans tarif en euros', () => {
  const unlim = reservationVars({ ...baseRes, payment_method: 'SUBSCRIPTION_UNLIMITED', price_cents: 0, paid_cents: 0 });
  assert.equal(unlim.price, 'Inclus dans votre abonnement');
  const details = new URL(unlim.calendar_url).searchParams.get('details');
  assert.ok(details.includes('Inclus dans votre abonnement'));
  assert.ok(!details.includes('0,00'));

  const quota = reservationVars({ ...baseRes, payment_method: 'SUBSCRIPTION_QUOTA', quota_days: 0.5, price_cents: 0, paid_cents: 0 });
  assert.equal(sp(quota.price), 'Inclus dans votre abonnement (0,5 jour de quota)');
});

test('reservationPriceLabel : code promo partiel, code promo 100 % et gratuit admin', () => {
  const partial = sp(reservationPriceLabel({
    ...baseRes, payment_method: 'STRIPE_ONE_OFF', price_cents: 5000, paid_cents: 3000,
    promo_code: 'JOURNEE-CAZALIA', promo_discount_cents: 2000,
  }));
  assert.equal(partial, '30,00 € (code JOURNEE-CAZALIA : −20,00 € sur 50,00 €)');

  const fullPromo = sp(reservationPriceLabel({
    ...baseRes, payment_method: 'STRIPE_ONE_OFF', payment_status: 'free', price_cents: 2000, paid_cents: 0,
    promo_code: 'JOURNEE-CAZALIA', promo_discount_cents: 2000,
  }));
  assert.equal(fullPromo, '0,00 € (code JOURNEE-CAZALIA : −20,00 € sur 20,00 €)');

  const freeAdmin = reservationPriceLabel({
    ...baseRes, payment_method: 'FREE_ADMIN', payment_status: 'free', price_cents: 2000, paid_cents: 0,
  });
  assert.equal(freeAdmin, 'Offert (sans frais)');
});

test('cancellationRefundInfo : messages adaptés par mode de couverture (jamais hors délai à tort)', () => {
  const unlim = cancellationRefundInfo({ ...baseRes, payment_method: 'SUBSCRIPTION_UNLIMITED' }, { refunded: false });
  assert.ok(unlim.includes('incluse dans votre abonnement'));
  assert.ok(!unlim.includes('hors délai'));

  const quotaOk = cancellationRefundInfo({ ...baseRes, payment_method: 'SUBSCRIPTION_QUOTA', quota_days: 1 }, { refunded: false, inWindow: true });
  assert.ok(quotaOk.includes('1 jour') && quotaOk.includes('restitué'));

  const quotaLate = cancellationRefundInfo({ ...baseRes, payment_method: 'SUBSCRIPTION_QUOTA', quota_days: 1 }, { refunded: false, inWindow: false });
  assert.ok(quotaLate.includes('pas restitué'));

  const promoFree = cancellationRefundInfo({ ...baseRes, payment_status: 'free', promo_code: 'JOURNEE-CAZALIA' }, { refunded: false });
  assert.ok(promoFree.includes('JOURNEE-CAZALIA'));
  assert.ok(!promoFree.includes('hors délai'));

  const paidOk = sp(cancellationRefundInfo({ ...baseRes, payment_status: 'paid', payment_method: 'STRIPE_ONE_OFF', paid_cents: 2000 }, { refunded: true, amount: 2000 }));
  assert.ok(paidOk.includes('20,00 €'));

  const paidLate = cancellationRefundInfo({ ...baseRes, payment_status: 'paid', payment_method: 'STRIPE_ONE_OFF', paid_cents: 2000 }, { refunded: false });
  assert.ok(paidLate.includes('hors délai'));
});

test('fulfillOrder propage promo_code et promo_discount_cents sur les réservations', () => {
  const userId = Number(db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES ('promo.mail@test.local', 'Promo Mail', 'Promo', 'Mail', '0600000099', 'h', 'member', 1)`
  ).run().lastInsertRowid);
  const spaceId = Number(db.prepare(
    `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, position, active)
     VALUES ('Open-space', 'zone', 'OPEN_SPACE', 1, 7, 0, 1, 1, 1)`
  ).run().lastInsertRowid);
  const promoId = Number(db.prepare(
    `INSERT INTO promo_codes (code, discount_type, discount_value, applicable_durations)
     VALUES ('JOURNEE-CAZALIA', 'fixed_amount', 2000, '["full_day"]')`
  ).run().lastInsertRowid);

  createPendingOrder({
    userId,
    sessionId: 'cs_promo_mail_1',
    items: [
      { space_id: spaceId, start_at: '2027-02-01T07:30:00.000Z', end_at: '2027-02-01T18:30:00.000Z', seats: 1, tarif_type: 'journee', price_cents: 5000, payment_method: 'STRIPE_ONE_OFF' },
    ],
    totalCents: 5000,
    promoId,
  });

  const res = fulfillOrder('cs_promo_mail_1', 'pi_1', 3000);
  assert.equal(res.created.length, 1);
  const row = db.prepare(`SELECT price_cents, paid_cents, promo_code, promo_discount_cents FROM reservations WHERE id = ?`).get(res.created[0]);
  assert.equal(row.price_cents, 5000);
  assert.equal(row.paid_cents, 3000);
  assert.equal(row.promo_code, 'JOURNEE-CAZALIA');
  assert.equal(row.promo_discount_cents, 2000);
});

test('renderTemplate(booking_confirmation) : lignes séparées code promo et zéro € pour abonnement', () => {
  const promoMail = renderTemplate('booking_confirmation', reservationVars({
    ...baseRes,
    payment_method: 'STRIPE_ONE_OFF',
    payment_status: 'free',
    price_cents: 2000,
    paid_cents: 0,
    promo_code: 'JOURNEE-CAZALIA',
    promo_discount_cents: 2000,
    first_name: 'Jean',
  }));
  assert.ok(promoMail.html.includes('Montant initial'));
  assert.ok(promoMail.html.includes('Code promo (JOURNEE-CAZALIA)'));
  assert.ok(promoMail.html.includes('Total payé'));
  assert.ok(sp(promoMail.html).includes('− 20,00 €'));
  assert.ok(sp(promoMail.html).includes('0,00 €'));

  const subMail = renderTemplate('booking_confirmation', reservationVars({
    ...baseRes,
    payment_method: 'SUBSCRIPTION_UNLIMITED',
    payment_status: 'free',
    price_cents: 0,
    paid_cents: 0,
    first_name: 'Jean',
  }));
  assert.ok(subMail.html.includes('Inclus dans votre abonnement'));
  assert.ok(!subMail.html.includes('€'));

  const rows = reservationPricingRows({
    ...baseRes,
    payment_method: 'SUBSCRIPTION_QUOTA',
    quota_days: 0.5,
  });
  assert.ok(sp(rows).includes('Inclus dans votre abonnement (0,5 jour de quota)'));
  assert.ok(!rows.includes('€'));
});
