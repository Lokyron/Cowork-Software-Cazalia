// Tests de fusion des ajouts identiques au panier (multi-places en 1 réservation)
// et de l'affichage du nombre de places dans l'e-mail de confirmation.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-cart-seats-'));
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
const { addHold, listCart, checkoutFree } = await import('../src/lib/cart.js');
const { previewBookingConfirmation, reservationVars } = await import('../src/lib/mailer.js');
const { parisLocalToUtcIso } = await import('../src/lib/time.js');

test.after(() => { fs.rmSync(TMP_DIR, { recursive: true, force: true }); });

const userId = Number(
  db.prepare(`INSERT INTO users (email, password_hash, display_name, role, email_verified) VALUES ('u@test.local', 'x', 'Jean Test', 'member', 1)`).run().lastInsertRowid
);
const spaceId = Number(
  db.prepare(`INSERT INTO spaces (name, kind, category, capacity, exclusive, credits_per_hour, price_half_day_cents, price_day_cents, active, online_bookable) VALUES ('Open Space', 'zone', 'OPEN_SPACE', 3, 0, 0, 1200, 2000, 1, 1)`).run().lastInsertRowid
);

test('addHold fusionne les ajouts identiques en 1 ligne avec seats cumulés', () => {
  const start = parisLocalToUtcIso(2027, 3, 15, 8 * 60 + 30);
  const end = parisLocalToUtcIso(2027, 3, 15, 19 * 60 + 30);

  const h1 = addHold(userId, spaceId, start, end, 1, { tarifType: 'journee' });
  assert.equal(h1.seats, 1);
  assert.equal(h1.cost, 2000);

  // Deuxième ajout sur le même créneau -> fusionne en 1 seule ligne de 2 places
  const h2 = addHold(userId, spaceId, start, end, 1, { tarifType: 'journee' });
  assert.equal(h2.id, h1.id);
  assert.equal(h2.seats, 2);
  assert.equal(h2.cost, 4000);

  const cart = listCart(userId);
  assert.equal(cart.holds.length, 1);
  assert.equal(cart.total, 4000);

  // Dépassement de la capacité (3 places max) -> COMPLET
  assert.throws(
    () => addHold(userId, spaceId, start, end, 2, { tarifType: 'journee' }),
    (e) => e.code === 'COMPLET'
  );
});

test('previewBookingConfirmation inclut le nombre de places si > 1', async () => {
  const start = parisLocalToUtcIso(2027, 3, 16, 8 * 60 + 30);
  const end = parisLocalToUtcIso(2027, 3, 16, 19 * 60 + 30);
  addHold(userId, spaceId, start, end, 2, { tarifType: 'journee', adminMode: true });
  const out = await checkoutFree(userId);
  const resId = out.reservations[0].reservationId;

  const preview = previewBookingConfirmation(resId);
  assert.ok(preview.html.includes('2 places'), 'le rendu HTML doit afficher 2 places');

  const vars = reservationVars({
    ref: 'CAZ-2027-00001', space_name: 'Open Space', start_at: start, end_at: end,
    seats: 2, price_cents: 4000, paid_cents: 4000, payment_status: 'paid',
  });
  assert.equal(vars.seats, '2');
  assert.equal(vars.seats_label, '2 places');
});
