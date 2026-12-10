// Tests des statuts sur le planning (confirmée, déplacée, annulée)
// et de la distinction entre annulation (conservée) et suppression définitive.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-planning-st-'));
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
const {
  reserve,
  moveReservation,
  adminCancelReservation,
  listPlanning,
  listMyReservations,
  getReservationDetail,
} = await import('../src/lib/booking.js');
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

test('listPlanning et listMyReservations reflètent déplacée, annulée et suppression définitive', async () => {
  const s1 = parisLocalToUtcIso(2027, 4, 12, 9 * 60);
  const e1 = parisLocalToUtcIso(2027, 4, 12, 11 * 60);
  const s2 = parisLocalToUtcIso(2027, 4, 13, 9 * 60);
  const e2 = parisLocalToUtcIso(2027, 4, 13, 11 * 60);

  const { reservationId: r1 } = reserve(memberId, spaceId, s1, e1, 1, { ignoreHours: true });
  moveReservation(r1, s2, e2, { ignoreHours: true, actorId: adminId });
  adminCancelReservation(r1, adminId);

  const { reservationId: r2 } = reserve(memberId, spaceId, s1, e1, 1, { ignoreHours: true });

  const from = parisLocalToUtcIso(2027, 4, 12, 0);
  const to = parisLocalToUtcIso(2027, 4, 15, 0);
  const planning = listPlanning({ from, to });
  assert.equal(planning.length, 2);
  const p1 = planning.find((x) => x.id === r1);
  assert.equal(p1.status, 'cancelled');
  assert.equal(p1.was_moved, 1);

  const mine = listMyReservations(memberId);
  assert.equal(mine.find((x) => x.id === r1).status, 'cancelled');
  assert.equal(mine.find((x) => x.id === r1).was_moved, 1);

  // Suppression définitive via DELETE /api/admin/reservations/:id
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/reservations/${r2}`, {
    method: 'DELETE',
  });
  assert.equal(res.status, 200);
  assert.equal(getReservationDetail(r2), null);
  assert.equal(listPlanning({ from, to }).length, 1);
});
