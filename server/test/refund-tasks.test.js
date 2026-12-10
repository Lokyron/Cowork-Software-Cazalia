// Tests de qualification des remboursements (annulée vs geste commercial)
// et de la route /api/admin/tasks (remboursements à qualifier, codes manquants, réclamations).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-refund-tasks-'));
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
const { requireAdmin } = await import('../src/middleware.js');
const { reserve, getReservationDetail } = await import('../src/lib/booking.js');
const { applyRefund } = await import('../src/lib/orders.js');
const { parisLocalToUtcIso } = await import('../src/lib/time.js');

test.after(() => { fs.rmSync(TMP_DIR, { recursive: true, force: true }); });

const adminId = Number(
  db.prepare(`INSERT INTO users (email, password_hash, display_name, role, email_verified) VALUES ('a@t.local', 'x', 'Admin', 'admin', 1)`).run().lastInsertRowid
);
const memberId = Number(
  db.prepare(`INSERT INTO users (email, password_hash, display_name, role, email_verified) VALUES ('m@t.local', 'x', 'Membre', 'member', 1)`).run().lastInsertRowid
);
const spaceId = Number(
  db.prepare(`INSERT INTO spaces (name, kind, capacity, exclusive, credits_per_hour, price_per_hour_cents, active, online_bookable) VALUES ('Salle', 'room', 4, 1, 0, 2000, 1, 1)`).run().lastInsertRowid
);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { id: adminId, role: 'admin', email: 'a@t.local' };
  next();
});
app.use('/api/admin', requireAdmin, adminRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
test.after(() => new Promise((r) => server.close(r)));
const base = () => `http://127.0.0.1:${server.address().port}`;

test('remboursement Stripe -> tâche à qualifier -> geste commercial ou annulation', async () => {
  const s1 = parisLocalToUtcIso(2027, 5, 10, 9 * 60);
  const e1 = parisLocalToUtcIso(2027, 5, 10, 11 * 60);
  const s2 = parisLocalToUtcIso(2027, 5, 11, 9 * 60);
  const e2 = parisLocalToUtcIso(2027, 5, 11, 11 * 60);

  const { reservationId: r1 } = reserve(memberId, spaceId, s1, e1, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_1',
  });
  const { reservationId: r2 } = reserve(memberId, spaceId, s2, e2, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_2',
  });

  // Remboursements Stripe
  applyRefund({ paymentIntent: 'pi_1', amountRefundedCents: 4000, amountCents: 4000 });
  applyRefund({ paymentIntent: 'pi_2', amountRefundedCents: 4000, amountCents: 4000 });

  // Les 2 réservations restent 'confirmed' en attente de qualification
  assert.equal(getReservationDetail(r1).status, 'confirmed');
  assert.equal(getReservationDetail(r1).payment_status, 'refunded');
  assert.equal(getReservationDetail(r1).refund_resolution, null);

  // Ajout d'une réclamation ouverte
  const claimId = Number(
    db.prepare(`INSERT INTO claims (first_name, last_name, email, kind, message) VALUES ('Luc', 'Martin', 'luc@t.local', 'remboursement', 'Local fermé ce matin')`).run().lastInsertRowid
  );

  // /api/admin/tasks liste les 2 remboursements à qualifier + les codes manquants + la réclamation
  const t1 = await (await fetch(`${base()}/api/admin/tasks`)).json();
  assert.equal(t1.unqualified_refunds.length, 2);
  assert.equal(t1.open_claims.length, 1);

  // Qualification r1 en geste commercial -> reste confirmed
  const resGoodwill = await fetch(`${base()}/api/admin/reservations/${r1}/refund-resolution`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resolution: 'goodwill' }),
  });
  assert.equal(resGoodwill.status, 200);
  assert.equal(getReservationDetail(r1).status, 'confirmed');
  assert.equal(getReservationDetail(r1).refund_resolution, 'goodwill');

  // Qualification r2 en annulée -> passe cancelled
  const resCancel = await fetch(`${base()}/api/admin/reservations/${r2}/refund-resolution`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resolution: 'cancelled' }),
  });
  assert.equal(resCancel.status, 200);
  assert.equal(getReservationDetail(r2).status, 'cancelled');
  assert.equal(getReservationDetail(r2).refund_resolution, 'cancelled');

  // Clôture de la réclamation
  const resClaim = await fetch(`${base()}/api/admin/claims/${claimId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'resolu' }),
  });
  assert.equal(resClaim.status, 200);

  const t2 = await (await fetch(`${base()}/api/admin/tasks`)).json();
  assert.equal(t2.unqualified_refunds.length, 0);
  assert.equal(t2.open_claims.length, 0);
});
