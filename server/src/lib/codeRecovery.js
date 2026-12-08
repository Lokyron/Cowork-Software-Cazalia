// Rattrapage automatique et manuel des codes d'accès (PIN porte + voucher Wi-Fi).
//
// Si une panne transitoire (ex. proxy Cloud UniFi api.ui.com indisponible,
// redémarrage serveur pendant le post-traitement) laisse une réservation confirmée
// à venir sans `voucher_code` ou sans `access_pin`, ce module :
//   1. détecte les réservations concernées (`listReservationsMissingCodes`) ;
//   2. régénère les codes manquants et renvoie l'e-mail de confirmation
//      (`recoverMissingCodes` appelé périodiquement, ou `regenerateReservationCodes`
//      déclenché par un administrateur).

import { db } from '../db.js';
import { ensureVoucherForReservation, isConfigured as isUnifiConfigured } from './unifi.js';
import { ensureAccessPinForReservation, isConfigured as isAccessConfigured } from './unifiAccess.js';
import { sendBookingConfirmation } from './mailer.js';
import { securityEvent } from './audit.js';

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
 * Régénère les codes manquants (voucher Wi-Fi et/ou PIN porte) pour une
 * réservation confirmée, puis renvoie optionnellement l'e-mail de confirmation.
 *
 * @param {number} reservationId
 * @param {{resendEmail?: boolean}} [opts]
 * @returns {Promise<{ok: boolean, voucher_code: string|null, access_pin: string|null, recovered: {wifi: boolean, access: boolean}, email: object|null}>}
 */
export async function regenerateReservationCodes(reservationId, { resendEmail = true } = {}) {
  const before = getCodesStmt.get(reservationId);
  if (!before || before.status !== 'confirmed') {
    return {
      ok: false,
      voucher_code: null,
      access_pin: null,
      recovered: { wifi: false, access: false },
      email: null,
    };
  }

  const hadWifi = Boolean(before.voucher_code && String(before.voucher_code).trim());
  const hadAccess = Boolean(before.access_pin && String(before.access_pin).trim());

  await Promise.allSettled([
    ensureVoucherForReservation(reservationId),
    ensureAccessPinForReservation(reservationId),
  ]);

  const after = getCodesStmt.get(reservationId);
  const wifiNow = after?.voucher_code && String(after.voucher_code).trim() ? after.voucher_code : null;
  const accessNow = after?.access_pin && String(after.access_pin).trim() ? after.access_pin : null;
  const recoveredWifi = !hadWifi && Boolean(wifiNow);
  const recoveredAccess = !hadAccess && Boolean(accessNow);

  let email = null;
  if (resendEmail) {
    email = await sendBookingConfirmation(reservationId).catch((err) => ({ sent: false, reason: err?.message || 'ERREUR' }));
  }

  return {
    ok: true,
    voucher_code: wifiNow,
    access_pin: accessNow,
    recovered: { wifi: recoveredWifi, access: recoveredAccess },
    email,
  };
}

let _running = false;

/**
 * Passe de rattrapage périodique : tente de générer les codes manquants sur les
 * réservations confirmées à venir, et renvoie l'e-mail de confirmation dès qu'au
 * moins un code manquant a été récupéré.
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
      if (res.recovered.wifi || res.recovered.access) {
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
