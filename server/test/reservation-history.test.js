// Numéro de réservation (CAZ-AAAA-NNNNN) et journal complet des manipulations
// (reservation_events) : création, déplacement, note, annulation, recherche admin.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-res-history-'));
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
const {
  reserve,
  moveReservation,
  setReservationNote,
  cancelReservation,
  listMyReservations,
  getReservationHistoryDetail,
} = await import('../src/lib/booking.js');
const { parisLocalToUtcIso } = await import('../src/lib/time.js');
const { renderTemplate, reservationVars } = await import('../src/lib/mailer.js');

const adminId = Number(db.prepare(
  `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
   VALUES ('admin.hist@test.local', 'Théo Admin', 'Théo', 'Admin', '0600000010', 'h', 'admin', 1)`
).run().lastInsertRowid);
const memberId = Number(db.prepare(
  `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
   VALUES ('jean.hist@test.local', 'Jean Dupont', 'Jean', 'Dupont', '0600000011', 'h', 'member', 1)`
).run().lastInsertRowid);
const spaceId = Number(db.prepare(
  `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, position, active)
   VALUES ('Open-space', 'zone', 'OPEN_SPACE', 1, 7, 0, 1, 1, 1)`
).run().lastInsertRowid);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const uid = Number(req.headers['x-test-uid']);
  if (uid === adminId) req.user = { id: adminId, role: 'admin', email: 'admin.hist@test.local' };
  else if (uid === memberId) req.user = { id: memberId, role: 'member', email: 'jean.hist@test.local' };
  next();
});
app.use('/api/admin', adminRouter);

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function futureMonday(offsetWeeks = 1) {
  const d = new Date(Date.now() + offsetWeeks * 7 * 86_400_000);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return {
    startIso: parisLocalToUtcIso(y, m, day, 510),
    endIso: parisLocalToUtcIso(y, m, day, 840),
  };
}

test('génération ref CAZ-AAAA-NNNNN, affichage mail et timeline complète', async () => {
  const slot1 = futureMonday(1);
  const slot2 = futureMonday(2);
  const { reservationId } = reserve(memberId, spaceId, slot1.startIso, slot1.endIso, 1, {
    tarifType: 'demi_journee',
    customCostCents: 0,
    paymentMethod: 'FREE_ADMIN',
    paymentStatus: 'free',
    actorUserId: adminId,
    actorRole: 'admin',
  });

  const mine = listMyReservations(memberId);
  assert.equal(mine.length, 1);
  assert.match(mine[0].ref, /^CAZ-\d{4}-\d{5}$/);
  const ref = mine[0].ref;

  // L'e-mail de confirmation contient la référence
  const mail = renderTemplate('booking_confirmation', reservationVars({ ...mine[0], first_name: 'Jean' }));
  assert.ok(mail.html.includes('Référence'));
  assert.ok(mail.html.includes(ref));

  // Déplacement, note, annulation -> tous journalisés
  moveReservation(reservationId, slot2.startIso, slot2.endIso, { id: adminId, role: 'admin' });
  setReservationNote(reservationId, 'Demande téléphone', { id: adminId, role: 'admin' });
  cancelReservation(reservationId, { id: memberId, role: 'member' });

  const detail = getReservationHistoryDetail(ref);
  assert.ok(detail);
  assert.equal(detail.reservation.id, Number(reservationId));
  assert.deepEqual(
    detail.events.map((e) => e.event_type),
    ['cancelled', 'note_updated', 'moved', 'created'],
  );
  assert.equal(detail.events[2].details.from.start_at, slot1.startIso);
  assert.equal(detail.events[2].details.to.start_at, slot2.startIso);
  assert.equal(detail.events[0].actor_name, 'Jean Dupont');

  // Routes admin : recherche par référence et fiche membre
  const histRes = await fetch(`${base}/api/admin/reservations/history?q=${encodeURIComponent(ref)}&status=moved`, {
    headers: { 'x-test-uid': String(adminId) },
  });
  assert.equal(histRes.status, 200);
  const hist = await histRes.json();
  assert.equal(hist.reservations.length, 1);
  assert.equal(hist.reservations[0].ref, ref);

  const memberRes = await fetch(`${base}/api/admin/members/${memberId}`, {
    headers: { 'x-test-uid': String(adminId) },
  });
  assert.equal(memberRes.status, 200);
  const memberData = await memberRes.json();
  assert.equal(memberData.reservations.length, 1);
  assert.equal(memberData.reservations[0].events.length, 4);

  const forbidden = await fetch(`${base}/api/admin/reservations/history`, {
    headers: { 'x-test-uid': String(memberId) },
  });
  assert.equal(forbidden.status, 403);
});
