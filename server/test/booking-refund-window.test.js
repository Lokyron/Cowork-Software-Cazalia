// Tests de la fenêtre de remboursement différenciée à l'annulation :
// 48 h pour l'Open Space, 24 h par défaut pour les autres catégories.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-refund-window-'));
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
const { reserve, cancelReservation, refundWindowHoursForCategory } = await import('../src/lib/booking.js');

test.after(() => { fs.rmSync(TMP_DIR, { recursive: true, force: true }); });

const memberId = Number(
  db.prepare(`INSERT INTO users (email, password_hash, display_name, role, email_verified) VALUES ('m@rw.local', 'x', 'Membre', 'member', 1)`).run().lastInsertRowid
);

const insertSpace = db.prepare(
  `INSERT INTO spaces (name, kind, category, capacity, exclusive, credits_per_hour, price_per_hour_cents, active, online_bookable)
   VALUES (?, ?, ?, ?, ?, 0, 2000, 1, 1)`
);

const openSpaceId = Number(insertSpace.run('Open Space Test', 'zone', 'OPEN_SPACE', 10, 0).lastInsertRowid);
const meetingRoomId = Number(insertSpace.run('Salle Test', 'room', 'MEETING_ROOM', 6, 1).lastInsertRowid);
const privateOfficeId = Number(insertSpace.run('Bureau Privé Test', 'room', 'PRIVATE_OFFICE', 2, 1).lastInsertRowid);
const confidentialId = Number(insertSpace.run('Focus Test', 'room', 'CONFIDENTIAL', 1, 1).lastInsertRowid);

test('refundWindowHoursForCategory retourne 48h pour OPEN_SPACE et 24h pour les autres catégories', () => {
  assert.equal(refundWindowHoursForCategory('OPEN_SPACE'), 48);
  assert.equal(refundWindowHoursForCategory('MEETING_ROOM'), 24);
  assert.equal(refundWindowHoursForCategory('PRIVATE_OFFICE'), 24);
  assert.equal(refundWindowHoursForCategory('CONFIDENTIAL'), 24);
  assert.equal(refundWindowHoursForCategory(null), 24);
});

test('annulation à 36h : remboursable pour salle de réunion / bureau privé (24h), hors délai pour Open Space (48h)', () => {
  const actor = { id: memberId, role: 'member' };
  const in36hStart = new Date(Date.now() + 36 * 3_600_000).toISOString();
  const in36hEnd = new Date(Date.now() + 38 * 3_600_000).toISOString();

  const { reservationId: rMeeting } = reserve(memberId, meetingRoomId, in36hStart, in36hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_m36',
  });
  const { reservationId: rOffice } = reserve(memberId, privateOfficeId, in36hStart, in36hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_o36',
  });
  const { reservationId: rConfidential } = reserve(memberId, confidentialId, in36hStart, in36hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_c36',
  });
  const { reservationId: rOpen } = reserve(memberId, openSpaceId, in36hStart, in36hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_os36',
  });

  const cMeeting = cancelReservation(rMeeting, actor);
  assert.equal(cMeeting.inWindow, true);
  assert.equal(cMeeting.refunded, true);
  assert.equal(cMeeting.amount, 4000);

  const cOffice = cancelReservation(rOffice, actor);
  assert.equal(cOffice.inWindow, true);
  assert.equal(cOffice.refunded, true);
  assert.equal(cOffice.amount, 4000);

  const cConfidential = cancelReservation(rConfidential, actor);
  assert.equal(cConfidential.inWindow, true);
  assert.equal(cConfidential.refunded, true);
  assert.equal(cConfidential.amount, 4000);

  const cOpen = cancelReservation(rOpen, actor);
  assert.equal(cOpen.inWindow, false);
  assert.equal(cOpen.refunded, false);
  assert.equal(cOpen.amount, 0);
});

test('annulation à 50h pour Open Space est remboursable ; à 12h pour salle de réunion est hors délai', () => {
  const actor = { id: memberId, role: 'member' };

  const in50hStart = new Date(Date.now() + 50 * 3_600_000).toISOString();
  const in50hEnd = new Date(Date.now() + 52 * 3_600_000).toISOString();
  const { reservationId: rOpen50 } = reserve(memberId, openSpaceId, in50hStart, in50hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_os50',
  });
  const cOpen50 = cancelReservation(rOpen50, actor);
  assert.equal(cOpen50.inWindow, true);
  assert.equal(cOpen50.refunded, true);
  assert.equal(cOpen50.amount, 4000);

  const in12hStart = new Date(Date.now() + 12 * 3_600_000).toISOString();
  const in12hEnd = new Date(Date.now() + 14 * 3_600_000).toISOString();
  const { reservationId: rMeeting12 } = reserve(memberId, meetingRoomId, in12hStart, in12hEnd, 1, {
    ignoreHours: true, paymentStatus: 'paid', paidCents: 4000, paymentMethod: 'STRIPE', paymentIntent: 'pi_m12',
  });
  const cMeeting12 = cancelReservation(rMeeting12, actor);
  assert.equal(cMeeting12.inWindow, false);
  assert.equal(cMeeting12.refunded, false);
  assert.equal(cMeeting12.amount, 0);
});
