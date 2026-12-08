// Rattrapage automatique et manuel des codes d'accès (PIN porte + voucher Wi-Fi).
//
// Politique de fiabilité :
//   - À la confirmation d'une réservation (`finalizeReservationCodesAndNotify`),
//     on tente de générer le voucher Wi-Fi et le PIN de porte.
//   - Si l'un des deux (ou les deux) manque (lorsque l'intégration correspondante
//     est configurée), l'e-mail de confirmation client N'EST PAS envoyé : on
//     alerte immédiatement le gestionnaire (`sendMissingCodesAlert` → contact@cazalia.fr)
//     et la réservation reste valide (le membre voit un encart grisé rassurant).
//   - Le worker périodique (`recoverMissingCodes`) ou l'administrateur depuis
//     le Planning (`regenerateReservationCodes` / `saveManualCodes`) débloque
//     la réservation et déclenche l'e-mail complet dès que tous les codes sont là.

import { db } from '../db.js';
import { ensureVoucherForReservation, isConfigured as isUnifiConfigured } from './unifi.js';
import { ensureAccessPinForReservation, isConfigured as isAccessConfigured } from './unifiAccess.js';
import { sendBookingConfirmation, sendMissingCodesAlert, sendNewBookingAdminNotification } from './mailer.js';
import { notifyAdminsNewBookingPush } from './push.js';
import { securityEvent } from './audit.js';
import { logReservationEvent } from './booking.js';

const listMissingStmt = db.prepare(
  `SELECT r.id, r.ref, r.user_id, r.space_id, r.start_at, r.end_at,
          r.voucher_code, r.access_pin, r.created_at,
          s.name AS space_name, u.display_name AS member_name, u.email AS member_email
     FROM reservations r
     JOIN spaces s ON s.id = r.space_id
     JOIN users u ON u.id = r.user_id
    WHERE r.status = 'confirmed'
      AND r.end_at > ?
      AND (
        (? = 1 AND (r.voucher_code IS NULL OR TRIM(r.voucher_code) = ''))
        OR (? = 1 AND (r.access_pin IS NULL OR TRIM(r.access_pin) = ''))
      )
    ORDER BY r.start_at ASC
    LIMIT ?`
);

const getCodesStmt = db.prepare(
  `SELECT id, status, voucher_code, access_pin FROM reservations WHERE id = ?`
);
const setVoucherCodeStmt = db.prepare(`UPDATE reservations SET voucher_code = ? WHERE id = ?`);
const setAccessPinStmt = db.prepare(`UPDATE reservations SET access_pin = ? WHERE id = ?`);

function hasText(val) {
  return Boolean(val && String(val).trim());
}

/**
 * Indique si une réservation dispose de tous les codes attendus selon les
 * intégrations actives (`unifi` / `unifiAccess`).
 *
 * @param {{voucher_code?: string|null, access_pin?: string|null}|null} reservation
 * @returns {{complete: boolean, missingWifi: boolean, missingAccess: boolean}}
 */
export function hasCompleteCodes(reservation) {
  const missingWifi = isUnifiConfigured() && !hasText(reservation?.voucher_code);
  const missingAccess = isAccessConfigured() && !hasText(reservation?.access_pin);
  return {
    complete: !missingWifi && !missingAccess,
    missingWifi,
    missingAccess,
  };
}

/**
 * Post-traitement unifié après confirmation d'une réservation :
 * génère Wi-Fi + PIN porte en parallèle. Si tous les codes attendus sont
 * présents, envoie l'e-mail de confirmation au client ; sinon, retient l'e-mail
 * client et envoie une alerte au gestionnaire.
 *
 * @param {number} reservationId
 * @returns {Promise<{complete: boolean, missingWifi: boolean, missingAccess: boolean, emailSent: boolean}>}
 */
export async function finalizeReservationCodesAndNotify(reservationId) {
  await Promise.allSettled([
    ensureVoucherForReservation(reservationId),
    ensureAccessPinForReservation(reservationId),
  ]);

  const row = getCodesStmt.get(reservationId);
  if (!row || row.status !== 'confirmed') {
    return { complete: false, missingWifi: false, missingAccess: false, emailSent: false };
  }

  await sendNewBookingAdminNotification(reservationId).catch(() => {});
  await notifyAdminsNewBookingPush(reservationId).catch(() => {});

  const state = hasCompleteCodes(row);
  if (state.complete) {
    const res = await sendBookingConfirmation(reservationId).catch(() => ({ sent: false }));
    return { ...state, emailSent: Boolean(res?.sent) };
  }

  securityEvent('confirmation_bloquee_codes_manquants', {
    reservation: reservationId,
    missingWifi: state.missingWifi,
    missingAccess: state.missingAccess,
  });
  try {
    logReservationEvent({
      reservationId,
      eventType: 'confirmation_held',
      details: { missingWifi: state.missingWifi, missingAccess: state.missingAccess },
    });
  } catch { /* ignore */ }
  await sendMissingCodesAlert(reservationId, {
    missingWifi: state.missingWifi,
    missingAccess: state.missingAccess,
  }).catch(() => {});

  return { ...state, emailSent: false };
}

/**
 * Liste les réservations confirmées à venir auxquelles il manque au moins un
 * code actif (selon les intégrations configurées).
 *
 * @param {{limit?: number, nowIso?: string}} [opts]
 * @returns {object[]}
 */
export function listReservationsMissingCodes({ limit = 50, nowIso = new Date().toISOString() } = {}) {
  const wantWifi = isUnifiConfigured() ? 1 : 0;
  const wantAccess = isAccessConfigured() ? 1 : 0;
  if (!wantWifi && !wantAccess) return [];
  return listMissingStmt.all(nowIso, wantWifi, wantAccess, Math.max(1, Number(limit) || 50));
}

/**
 * Enregistre des codes saisis manuellement par l'administrateur.
 *
 * @param {number} reservationId
 * @param {{voucherCode?: string, accessPin?: string, actorUserId?: number|null}} params
 */
export function saveManualCodes(reservationId, { voucherCode, accessPin, actorUserId = null } = {}) {
  const row = getCodesStmt.get(reservationId);
  if (!row) return null;
  const updated = {};

  if (voucherCode !== undefined) {
    const clean = String(voucherCode ?? '').trim();
    if (clean && clean !== String(row.voucher_code ?? '').trim()) {
      setVoucherCodeStmt.run(clean, reservationId);
      updated.voucher_code = clean;
      try {
        logReservationEvent({
          reservationId,
          eventType: 'voucher_manual',
          actorUserId,
          actorRole: actorUserId ? 'admin' : 'system',
          details: { voucher_code: clean },
        });
      } catch { /* ignore */ }
    }
  }

  if (accessPin !== undefined) {
    const clean = String(accessPin ?? '').trim();
    if (clean && clean !== String(row.access_pin ?? '').trim()) {
      setAccessPinStmt.run(clean, reservationId);
      updated.access_pin = clean;
      try {
        logReservationEvent({
          reservationId,
          eventType: 'access_pin_manual',
          actorUserId,
          actorRole: actorUserId ? 'admin' : 'system',
          details: { access_pin: clean },
        });
      } catch { /* ignore */ }
    }
  }

  const after = getCodesStmt.get(reservationId);
  return {
    voucher_code: hasText(after?.voucher_code) ? after.voucher_code : null,
    access_pin: hasText(after?.access_pin) ? after.access_pin : null,
    ...hasCompleteCodes(after),
    updated,
  };
}

/**
 * Régénère les codes manquants (voucher Wi-Fi et/ou PIN porte) pour une
 * réservation confirmée, puis renvoie optionnellement l'e-mail de confirmation
 * (uniquement si les codes requis sont complets).
 *
 * @param {number} reservationId
 * @param {{resendEmail?: boolean}} [opts]
 * @returns {Promise<{ok: boolean, voucher_code: string|null, access_pin: string|null, complete: boolean, missingWifi: boolean, missingAccess: boolean, recovered: {wifi: boolean, access: boolean}, email: object|null}>}
 */
export async function regenerateReservationCodes(reservationId, { resendEmail = true } = {}) {
  const before = getCodesStmt.get(reservationId);
  if (!before || before.status !== 'confirmed') {
    return {
      ok: false,
      voucher_code: null,
      access_pin: null,
      complete: false,
      missingWifi: false,
      missingAccess: false,
      recovered: { wifi: false, access: false },
      email: null,
    };
  }

  const hadWifi = hasText(before.voucher_code);
  const hadAccess = hasText(before.access_pin);

  await Promise.allSettled([
    ensureVoucherForReservation(reservationId),
    ensureAccessPinForReservation(reservationId),
  ]);

  const after = getCodesStmt.get(reservationId);
  const wifiNow = hasText(after?.voucher_code) ? after.voucher_code : null;
  const accessNow = hasText(after?.access_pin) ? after.access_pin : null;
  const recoveredWifi = !hadWifi && Boolean(wifiNow);
  const recoveredAccess = !hadAccess && Boolean(accessNow);
  const state = hasCompleteCodes(after);

  let email = null;
  if (resendEmail && state.complete) {
    email = await sendBookingConfirmation(reservationId).catch((err) => ({ sent: false, reason: err?.message || 'ERREUR' }));
  }

  return {
    ok: true,
    voucher_code: wifiNow,
    access_pin: accessNow,
    ...state,
    recovered: { wifi: recoveredWifi, access: recoveredAccess },
    email,
  };
}

let _running = false;

/**
 * Passe de rattrapage périodique : tente de générer les codes manquants sur les
 * réservations confirmées à venir, et n'envoie l'e-mail de confirmation que
 * lorsque la réservation dispose de TOUS ses codes requis.
 *
 * @param {{limit?: number, nowIso?: string}} [opts]
 * @returns {Promise<{checked: number, recovered: number, skipped?: boolean}>}
 */
export async function recoverMissingCodes({ limit = 20, nowIso = new Date().toISOString() } = {}) {
  if (_running) return { checked: 0, recovered: 0, skipped: true };
  _running = true;
  try {
    const rows = listReservationsMissingCodes({ limit, nowIso });
    let recoveredCount = 0;
    for (const r of rows) {
      const res = await regenerateReservationCodes(r.id, { resendEmail: false });
      if ((res.recovered.wifi || res.recovered.access) && res.complete) {
        recoveredCount++;
        await sendBookingConfirmation(r.id).catch(() => {});
        securityEvent('codes_rattrapes', {
          reservation: r.id,
          wifi: res.recovered.wifi,
          access: res.recovered.access,
        });
      }
    }
    return { checked: rows.length, recovered: recoveredCount };
  } finally {
    _running = false;
  }
}
