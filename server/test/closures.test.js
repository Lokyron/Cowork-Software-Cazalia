// Tests des fermetures exceptionnelles (jours ponctuels et périodes définies) :
// modèle, blocage des réservations clients, bypass admin, calendrier mensuel
// et routes /api/admin/closures + /api/admin/planning + /api/closures.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-closures-'));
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
const { createClosure, deleteClosure, isDateClosed, listClosures } = await import('../src/lib/closures.js');
const { withinOpeningHours, monthAvailability, reserve } = await import('../src/lib/booking.js');
const { parisLocalToUtcIso } = await import('../src/lib/time.js');
const { default: express } = await import('express');
const { default: cookieParser } = await import('cookie-parser');
const { attachUser, requireAdmin } = await import('../src/middleware.js');
const { adminRouter } = await import('../src/routes/admin.js');
const { spacesRouter } = await import('../src/routes/spaces.js');

test.after(() => { fs.rmSync(TMP_DIR, { recursive: true, force: true }); });

const insUser = db.prepare(
  `INSERT INTO users (email, password_hash, display_name, role, email_verified) VALUES (?, 'x', ?, ?, 1)`
);
const ADMIN_ID = Number(insUser.run('admin@test.local', 'Admin', 'admin').lastInsertRowid);
const MEMBER_ID = Number(insUser.run('member@test.local', 'Membre', 'member').lastInsertRowid);

const insSpace = db.prepare(
  `INSERT INTO spaces (name, kind, capacity, exclusive, credits_per_hour, price_per_hour_cents, active, online_bookable)
   VALUES ('Salle Test', 'room', 6, 1, 0, 2000, 1, 1)`
);
const SPACE_ID = Number(insSpace.run().lastInsertRowid);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const uid = Number(req.headers['x-test-uid']);
  if (uid === ADMIN_ID) req.user = { id: ADMIN_ID, role: 'admin', email: 'admin@test.local' };
  else if (uid === MEMBER_ID) req.user = { id: MEMBER_ID, role: 'member', email: 'member@test.local' };
  next();
});
app.use('/api', spacesRouter);
app.use('/api/admin', requireAdmin, adminRouter);

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
test.after(() => new Promise((r) => server.close(r)));
const baseUrl = () => `http://127.0.0.1:${server.address().port}`;

async function req(method, urlPath, { uid, body } = {}) {
  const headers = {};
  if (uid) headers['x-test-uid'] = String(uid);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl()}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

test('fermeture ponctuelle et période : validation, blocage client, bypass admin et réouverture', () => {
  assert.throws(() => createClosure({ startDate: '2026-02-30' }), (e) => e.code === 'DATE_INVALIDE');
  assert.throws(
    () => createClosure({ startDate: '2027-01-10', endDate: '2027-01-08' }),
    (e) => e.code === 'PERIODE_INVALIDE'
  );

  // Réservation confirmée existante le 2027-01-14 (jeudi)
  const existingStart = parisLocalToUtcIso(2027, 1, 14, 9 * 60);
  const existingEnd = parisLocalToUtcIso(2027, 1, 14, 11 * 60);
  reserve(MEMBER_ID, SPACE_ID, existingStart, existingEnd, 1, { allowOverbooking: true, ignoreHours: true });

  // 1. Fermeture ponctuelle le 2027-01-12 (mardi)
  const single = createClosure({ startDate: '2027-01-12', reason: 'Impératif personnel', createdBy: ADMIN_ID });
  assert.equal(single.closure.start_date, '2027-01-12');
  assert.equal(single.closure.end_date, '2027-01-12');
  assert.equal(single.conflicting_reservations, 0);
  assert.equal(isDateClosed('2027-01-12'), true);
  assert.equal(isDateClosed('2027-01-13'), false);

  // 2. Fermeture sur une période (2027-01-14 au 2027-01-16) -> détecte 1 conflit
  const range = createClosure({
    startDate: '2027-01-14',
    endDate: '2027-01-16',
    reason: 'Congés',
    createdBy: ADMIN_ID,
  });
  assert.equal(range.conflicting_reservations, 1);

  // Horaires et réservation client bloqués sur les jours fermés
  const closedStart = parisLocalToUtcIso(2027, 1, 12, 10 * 60);
  const closedEnd = parisLocalToUtcIso(2027, 1, 12, 11 * 60);
  assert.equal(withinOpeningHours(closedStart, closedEnd), false);
  assert.throws(
    () => reserve(MEMBER_ID, SPACE_ID, closedStart, closedEnd),
    (e) => e.code === 'HORS_HORAIRES'
  );

  // L'admin peut forcer avec ignoreHours
  const forced = reserve(MEMBER_ID, SPACE_ID, closedStart, closedEnd, 1, { ignoreHours: true });
  assert.ok(forced.reservationId > 0);

  // monthAvailability marque les jours fermés en 'closed'
  const avail = monthAvailability(SPACE_ID, '2027-01', { now: new Date('2027-01-05T10:00:00.000Z') });
  const day12 = avail.days.find((d) => d.date === '2027-01-12');
  const day13 = avail.days.find((d) => d.date === '2027-01-13');
  const day15 = avail.days.find((d) => d.date === '2027-01-15');
  assert.equal(day12.status, 'closed');
  assert.equal(day12.seats_left, null);
  assert.equal(day13.status, 'open');
  assert.equal(day15.status, 'closed');

  // Suppression -> réouverture
  assert.equal(deleteClosure(single.closure.id), true);
  assert.equal(isDateClosed('2027-01-12'), false);
  assert.equal(withinOpeningHours(closedStart, closedEnd), true);
  deleteClosure(range.closure.id);
  assert.equal(listClosures().length, 0);
});

test('fermeture demi-journée et événement spécial ciblé sur une salle', () => {
  // Création d'un second espace pour vérifier l'isolation par salle
  const otherSpaceId = Number(db.prepare(
    `INSERT INTO spaces (name, kind, capacity, exclusive, credits_per_hour, price_per_hour_cents, active, online_bookable)
     VALUES ('Open Space Test', 'zone', 10, 0, 0, 1000, 1, 1)`
  ).run().lastInsertRowid);

  // Demi-journée matin (08:30 - 14:00) le 2027-02-10
  const halfDay = createClosure({
    startDate: '2027-02-10',
    kind: 'closure',
    startTime: '08:30',
    endTime: '14:00',
    reason: 'Fermé le matin',
    createdBy: ADMIN_ID,
  });
  const morningStart = parisLocalToUtcIso(2027, 2, 10, 9 * 60);
  const morningEnd = parisLocalToUtcIso(2027, 2, 10, 11 * 60);
  const afternoonStart = parisLocalToUtcIso(2027, 2, 10, 14 * 60 + 30);
  const afternoonEnd = parisLocalToUtcIso(2027, 2, 10, 16 * 60 + 30);

  assert.equal(withinOpeningHours(morningStart, morningEnd, SPACE_ID), false);
  assert.equal(withinOpeningHours(afternoonStart, afternoonEnd, SPACE_ID), true);

  const availMatin = monthAvailability(SPACE_ID, '2027-02', {
    tarifType: 'demi_journee',
    slot: 'matin',
    now: new Date('2027-02-01T10:00:00.000Z'),
  });
  const availAprem = monthAvailability(SPACE_ID, '2027-02', {
    tarifType: 'demi_journee',
    slot: 'aprem',
    now: new Date('2027-02-01T10:00:00.000Z'),
  });
  assert.equal(availMatin.days.find((d) => d.date === '2027-02-10').status, 'closed');
  assert.equal(availAprem.days.find((d) => d.date === '2027-02-10').status, 'open');

  // Événement spécial uniquement sur SPACE_ID le 2027-02-12 après-midi
  const special = createClosure({
    startDate: '2027-02-12',
    kind: 'special_event',
    startTime: '14:00',
    endTime: '19:30',
    spaceId: SPACE_ID,
    reason: 'Rencontre pro',
    createdBy: ADMIN_ID,
  });
  const evStart = parisLocalToUtcIso(2027, 2, 12, 15 * 60);
  const evEnd = parisLocalToUtcIso(2027, 2, 12, 17 * 60);
  assert.equal(withinOpeningHours(evStart, evEnd, SPACE_ID), false);
  assert.equal(withinOpeningHours(evStart, evEnd, otherSpaceId), true);

  deleteClosure(halfDay.closure.id);
  deleteClosure(special.closure.id);
});

test('routes API fermetures : contrôle d’accès admin, planning et route publique', async () => {
  // Un membre ne peut pas gérer les fermetures
  const deniedList = await req('GET', '/api/admin/closures', { uid: MEMBER_ID });
  assert.equal(deniedList.status, 403);
  const deniedCreate = await req('POST', '/api/admin/closures', {
    uid: MEMBER_ID,
    body: { start_date: '2027-02-10' },
  });
  assert.equal(deniedCreate.status, 403);

  // Création par l'admin
  const created = await req('POST', '/api/admin/closures', {
    uid: ADMIN_ID,
    body: { start_date: '2027-02-10', end_date: '2027-02-12', reason: 'Fermeture test' },
  });
  assert.equal(created.status, 201);
  const closureId = created.json.closure.id;

  // Planning admin inclut les fermetures de la semaine
  const planningFrom = parisLocalToUtcIso(2027, 2, 8, 0);
  const planningTo = parisLocalToUtcIso(2027, 2, 15, 0);
  const planning = await req(
    'GET',
    `/api/admin/planning?from=${encodeURIComponent(planningFrom)}&to=${encodeURIComponent(planningTo)}`,
    { uid: ADMIN_ID }
  );
  assert.equal(planning.status, 200);
  assert.equal(planning.json.closures.length, 1);
  assert.equal(planning.json.closures[0].reason, 'Fermeture test');

  // Route publique /api/closures
  const pub = await req('GET', '/api/closures?from=2027-02-08&to=2027-02-14');
  assert.equal(pub.status, 200);
  assert.equal(pub.json.closures.length, 1);
  assert.equal(pub.json.closures[0].created_by, undefined);

  // Route publique /api/availability expose closed: true sur un jour fermé, false sinon
  const avClosed = await req(
    'GET',
    `/api/availability?space_id=${SPACE_ID}&from=${encodeURIComponent(parisLocalToUtcIso(2027, 2, 10, 9 * 60))}&to=${encodeURIComponent(parisLocalToUtcIso(2027, 2, 10, 11 * 60))}&seats=1`
  );
  assert.equal(avClosed.status, 200);
  assert.equal(avClosed.json.closed, true);

  const avOpen = await req(
    'GET',
    `/api/availability?space_id=${SPACE_ID}&from=${encodeURIComponent(parisLocalToUtcIso(2027, 2, 15, 9 * 60))}&to=${encodeURIComponent(parisLocalToUtcIso(2027, 2, 15, 11 * 60))}&seats=1`
  );
  assert.equal(avOpen.status, 200);
  assert.equal(avOpen.json.closed, false);

  // Suppression par l'admin
  const del = await req('DELETE', `/api/admin/closures/${closureId}`, { uid: ADMIN_ID });
  assert.equal(del.status, 200);
  assert.equal(del.json.ok, true);
});
