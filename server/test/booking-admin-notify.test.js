import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-booking-notify-')), 'test.db');
process.env.DB_PATH = TMP_DB;
process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SCRYPT_N = '16384';

const settings = await import('../src/lib/settings.js');
const { sendNewBookingAdminNotification } = await import('../src/lib/mailer.js');
const { finalizeReservationCodesAndNotify } = await import('../src/lib/codeRecovery.js');
const { db } = await import('../src/db.js');

test.after(() => { fs.rmSync(path.dirname(TMP_DB), { recursive: true, force: true }); });

function mockBrevoFetch() {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 201, text: async () => JSON.stringify({ messageId: '<msg-notify-1>' }) };
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}

function seedReservation({ notes = 'Besoin prise secteur', phone = '0612345678' } = {}) {
  const u = db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES (?, ?, ?, ?, ?, 'x:y', 'member', 1)`
  ).run(`jean.${Date.now()}.${Math.random()}@example.com`, 'Jean Dupont', 'Jean', 'Dupont', phone);

  const s = db.prepare(
    `INSERT INTO spaces (name, kind, category, online_bookable, capacity, exclusive, credits_per_hour, price_per_hour_cents, active)
     VALUES ('Salle Verrière', 'room', 'MEETING_ROOM', 1, 6, 1, 0, 2500, 1)`
  ).run();

  const start = '2026-12-10T09:00:00.000Z';
  const end = '2026-12-10T11:00:00.000Z';
  const r = db.prepare(
    `INSERT INTO reservations (user_id, space_id, start_at, end_at, status, seats, price_cents, paid_cents, payment_status, payment_method, ref, note)
     VALUES (?, ?, ?, ?, 'confirmed', 1, 5000, 5000, 'paid', 'STRIPE_ONE_OFF', ?, ?)`
  ).run(u.lastInsertRowid, s.lastInsertRowid, start, end, `CAZ-2026-${Math.floor(10000 + Math.random() * 89999)}`, notes);

  return Number(r.lastInsertRowid);
}

test('sendNewBookingAdminNotification envoie un e-mail complet à contact@cazalia.fr', async () => {
  settings.setSmtp({ from_email: 'no-reply@cazalia.fr', from_name: 'Cazalia' });
  settings.setBrevo({ api_key: 'xkeysib-test-key' });
  settings.setMail({ provider: 'brevo' });

  const resId = seedReservation();
  const stub = mockBrevoFetch();
  try {
    const out = await sendNewBookingAdminNotification(resId);
    assert.equal(out.sent, true);
    assert.equal(stub.calls.length, 1);

    const payload = stub.calls[0].body;
    assert.deepEqual(payload.to, [{ email: 'contact@cazalia.fr' }]);
    assert.match(payload.subject, /Nouvelle réservation - Salle Verrière/);
    assert.match(payload.subject, /Jean Dupont/);
    assert.match(payload.htmlContent, /Salle Verrière/);
    assert.match(payload.htmlContent, /Jean Dupont/);
    assert.match(payload.htmlContent, /0612345678/);
    assert.match(payload.htmlContent, /Besoin prise secteur/);
    assert.match(payload.htmlContent, /50,00/);
    assert.deepEqual(payload.tags, ['new_booking_admin']);
    assert.ok(payload.replyTo?.email);
  } finally {
    stub.restore();
  }
});

test('finalizeReservationCodesAndNotify déclenche la notification admin vers contact@cazalia.fr', async () => {
  settings.setSmtp({ from_email: 'no-reply@cazalia.fr', from_name: 'Cazalia' });
  settings.setBrevo({ api_key: 'xkeysib-test-key' });
  settings.setMail({ provider: 'brevo' });

  const resId = seedReservation({ notes: '', phone: '' });
  const stub = mockBrevoFetch();
  try {
    await finalizeReservationCodesAndNotify(resId);
    const adminCalls = stub.calls.filter((c) => c.body.tags?.includes('new_booking_admin'));
    assert.equal(adminCalls.length, 1);
    assert.deepEqual(adminCalls[0].body.to, [{ email: 'contact@cazalia.fr' }]);
  } finally {
    stub.restore();
  }
});
