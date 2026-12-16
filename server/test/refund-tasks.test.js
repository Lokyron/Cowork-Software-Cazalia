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
const { reserve, cancelReservation, getReservationDetail, listCancelledRefundTasks } = await import('../src/lib/booking.js');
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

test('annulation laisse payment_status=paid -> cancelled_refunds (48h vs 24h) -> refund-dismiss clôture', async () => {
  const openSpaceId = Number(
    db.prepare(`INSERT INTO spaces (name, kind, category, capacity, exclusive, credits_per_hour, price_per_hour_cents, active, online_bookable) VALUES ('Open Space Tasks', 'zone', 'OPEN_SPACE', 10, 0, 0, 1000, 1, 1)`).run().lastInsertRowid
  );
  const meetingId = Number(
    db.prepare(`INSERT INTO spaces (name, kind, category, capacity, exclusive, credits_per_hour, price_per_hour_cents, active, online_bookable) VALUES ('Salle Tasks', 'room', 'MEETING_ROOM', 6, 1, 0, 2000, 1, 1)`).run().lastInsertRowid
  );

  // Créneau dans 36h : hors délai pour OPEN_SPACE (48h), dans le délai pour MEETING_ROOM (24h)
  const in36hStart = new Date(Date.now() + 36 * 3_600_000).toISOString();
  const in36hEnd = new Date(Date.now() + 38 * 3_600_000).toISOString();

  const { reservationId: rOpen } = reserve(memberId, openSpaceId, in36hStart, in36hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 2000, paymentMethod: 'STRIPE', paymentIntent: 'pi_open_36',
  });
  const { reservationId: rMeeting } = reserve(memberId, meetingId, in36hStart, in36hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_meet_36',
  });

  // Annulation membre sur Open Space : reste 'paid'
  const cOpen = cancelReservation(rOpen, { id: memberId, role: 'member' });
  assert.equal(cOpen.cancelled, true);
  assert.equal(cOpen.inWindow, false);
  assert.equal(cOpen.refunded, false);
  assert.equal(getReservationDetail(rOpen).status, 'cancelled');
  assert.equal(getReservationDetail(rOpen).payment_status, 'paid');

  // Annulation admin via route HTTP sur Meeting Room : reste 'paid' et sans paymentIntent
  const cancelResp = await fetch(`${base()}/api/admin/reservations/${rMeeting}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notify: false }),
  });
  assert.equal(cancelResp.status, 200);
  const cancelBody = await cancelResp.json();
  assert.equal(cancelBody.cancelled, true);
  assert.equal(cancelBody.refunded, true);
  assert.equal(cancelBody.amount, 4000);
  assert.equal('paymentIntent' in cancelBody, false);
  assert.equal(getReservationDetail(rMeeting).payment_status, 'paid');

  // Vérification de listCancelledRefundTasks() et GET /api/admin/tasks
  const directTasks = listCancelledRefundTasks();
  const openTask = directTasks.find((t) => t.id === rOpen);
  const meetTask = directTasks.find((t) => t.id === rMeeting);
  assert.ok(openTask);
  assert.ok(meetTask);
  assert.equal(openTask.window_hours, 48);
  assert.equal(openTask.in_window, false);
  assert.equal(openTask.amount_cents, 2000);
  assert.equal(openTask.cancelled_by, 'member');
  assert.ok(openTask.created_at);
  assert.ok(openTask.cancelled_at);
  assert.ok(Math.abs(openTask.hours_before_start - 36) <= 0.2);

  assert.equal(meetTask.window_hours, 24);
  assert.equal(meetTask.in_window, true);
  assert.equal(meetTask.amount_cents, 4000);
  assert.equal(meetTask.cancelled_by, 'admin');

  const apiTasks = await (await fetch(`${base()}/api/admin/tasks`)).json();
  assert.ok(Array.isArray(apiTasks.cancelled_refunds));
  assert.equal(apiTasks.cancelled_refunds.length, 2);

  // Sans Stripe configuré, POST /refund renvoie 502 STRIPE_REFUND_FAILED
  const refundFail = await fetch(`${base()}/api/admin/reservations/${rMeeting}/refund`, { method: 'POST' });
  assert.equal(refundFail.status, 502);
  const refundFailBody = await refundFail.json();
  assert.equal(refundFailBody.error, 'STRIPE_REFUND_FAILED');

  // Clôture sans remboursement via POST /refund-dismiss
  const dismiss1 = await fetch(`${base()}/api/admin/reservations/${rOpen}/refund-dismiss`, { method: 'POST' });
  assert.equal(dismiss1.status, 200);
  assert.equal((await dismiss1.json()).ok, true);
  assert.equal(getReservationDetail(rOpen).refund_resolution, 'no_refund');

  const ev = db.prepare(
    `SELECT event_type, actor_role FROM reservation_events WHERE reservation_id = ? AND event_type = 'refund_dismissed'`
  ).get(rOpen);
  assert.ok(ev);
  assert.equal(ev.actor_role, 'admin');

  const dismiss2 = await fetch(`${base()}/api/admin/reservations/${rMeeting}/refund-dismiss`, { method: 'POST' });
  assert.equal(dismiss2.status, 200);

  const apiTasksAfter = await (await fetch(`${base()}/api/admin/tasks`)).json();
  assert.equal(apiTasksAfter.cancelled_refunds.length, 0);
});
