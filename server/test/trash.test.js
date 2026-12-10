import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-trash-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.APP_SECRET = 'test-trash-secret-32-bytes-minimum!!';
process.env.SCRYPT_N = '16384';

const { db } = await import('../src/db.js');
const { hashPassword } = await import('../src/auth.js');
const { deleteUserAccount } = await import('../src/lib/users.js');
const { adminDeleteReservation } = await import('../src/lib/booking.js');
const { createClosure, deleteClosure } = await import('../src/lib/closures.js');
const { moveToTrash, listTrash, restoreTrashItem, purgeExpiredTrash } = await import('../src/lib/trash.js');

const adminId = db.prepare(
  `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, profile_completed)
   VALUES ('admin@test.fr', 'Admin Test', 'Admin', 'Test', '0600000000', ?, 'admin', 1, 1)`
).run(hashPassword('AdminStrong123!')).lastInsertRowid;

const memberId = db.prepare(
  `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified, profile_completed)
   VALUES ('membre@test.fr', 'Alice Test', 'Alice', 'Test', '0611111111', ?, 'member', 1, 1)`
).run(hashPassword('MemberStrong123!')).lastInsertRowid;

const spaceId = db.prepare(
  `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, price_per_hour_cents, active)
   VALUES ('Salle Test', 'room', 'MEETING_ROOM', 1, 4, 1, 0, 2000, 1)`
).run().lastInsertRowid;

test.after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('reservation: suppression puis restauration à l’identique et blocage sur conflit', async () => {
  const start = '2027-06-15T08:00:00.000Z';
  const end = '2027-06-15T10:00:00.000Z';
  const resId = db.prepare(
    `INSERT INTO reservations (user_id, space_id, start_at, end_at, status, seats, price_cents, payment_status, voucher_code, access_pin)
     VALUES (?, ?, ?, ?, 'confirmed', 1, 4000, 'paid', 'OLD-CODE', '999999')`
  ).run(memberId, spaceId, start, end).lastInsertRowid;

  const raw = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(resId);
  adminDeleteReservation(resId);
  const trashId = moveToTrash({
    entityType: 'reservation',
    entityId: resId,
    label: 'Salle Test · Alice Test',
    payload: { reservation: raw },
    deletedBy: adminId,
  });

  // 1) Restauration réussie quand le créneau est libre (anciens codes effacés pour régénération)
  const restored = await restoreTrashItem(trashId, adminId);
  assert.equal(restored.ok, true);
  assert.equal(restored.entity_type, 'reservation');
  const rowAfter = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(restored.restored_id);
  assert.equal(rowAfter.start_at, start);
  assert.equal(rowAfter.voucher_code, null);
  assert.equal(rowAfter.access_pin, null);

  // 2) Re-suppression, puis un autre client prend le créneau -> restauration bloquée
  const raw2 = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(restored.restored_id);
  adminDeleteReservation(restored.restored_id);
  const trashId2 = moveToTrash({
    entityType: 'reservation',
    entityId: restored.restored_id,
    label: 'Salle Test · Alice Test',
    payload: { reservation: raw2 },
    deletedBy: adminId,
  });

  db.prepare(
    `INSERT INTO reservations (user_id, space_id, start_at, end_at, status, seats, price_cents, payment_status)
     VALUES (?, ?, ?, ?, 'confirmed', 1, 4000, 'paid')`
  ).run(adminId, spaceId, start, end);

  await assert.rejects(
    () => restoreTrashItem(trashId2, adminId),
    (err) => err.code === 'CRENEAU_DEJA_REPRIS' && /Créneau déjà repris/.test(err.details)
  );
});

test('membre: suppression en corbeille et restauration', async () => {
  const userSnap = db.prepare(`SELECT * FROM users WHERE id = ?`).get(memberId);
  deleteUserAccount(memberId);
  assert.equal(db.prepare(`SELECT id FROM users WHERE id = ?`).get(memberId), undefined);

  const trashId = moveToTrash({
    entityType: 'user',
    entityId: memberId,
    label: 'Alice Test (membre@test.fr)',
    payload: { user: userSnap, reservations: [] },
    deletedBy: adminId,
  });

  const restored = await restoreTrashItem(trashId, adminId);
  assert.equal(restored.ok, true);
  assert.equal(restored.entity_type, 'user');
  const restoredUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(restored.restored_id);
  assert.equal(restoredUser.email, 'membre@test.fr');
});

test('fermeture et expiration 30 jours', async () => {
  const created = createClosure({ startDate: '2027-08-15', endDate: '2027-08-15', reason: 'Férié', createdBy: adminId });
  const c = created.closure || created;
  deleteClosure(c.id);
  const trashId = moveToTrash({
    entityType: 'closure',
    entityId: c.id,
    label: 'Fermeture du 2027-08-15',
    payload: { closure: c },
    deletedBy: adminId,
  });
  assert.equal(listTrash({ type: 'closure' }).length, 1);

  const restored = await restoreTrashItem(trashId, adminId);
  assert.equal(restored.ok, true);

  // Élément expiré (> 30 jours) purgé automatiquement
  db.prepare(
    `INSERT INTO trash_items (entity_type, entity_id, label, payload, deleted_at, expires_at)
     VALUES ('prospect', 999, 'Vieux Prospect', '{}', '2020-01-01T00:00:00.000Z', '2020-02-01T00:00:00.000Z')`
  ).run();
  const purged = purgeExpiredTrash();
  assert.equal(purged, 1);
});
