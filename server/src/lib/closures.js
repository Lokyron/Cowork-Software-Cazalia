import { db } from '../db.js';
import { fail } from './errors.js';
import { parisLocalToUtcIso } from './time.js';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Vérifie qu'une chaîne est une date civile valide au format `YYYY-MM-DD`.
 * @param {unknown} raw Valeur à valider.
 * @returns {string} Date validée (`YYYY-MM-DD`).
 * @throws {Error} `DATE_INVALIDE` si le format ou le jour est invalide.
 */
export function parseDateKey(raw) {
  if (typeof raw !== 'string') throw fail('DATE_INVALIDE');
  const m = DATE_RE.exec(raw.trim());
  if (!m) throw fail('DATE_INVALIDE');
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw fail('DATE_INVALIDE');
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

const listAllStmt = db.prepare(
  `SELECT id, start_date, end_date, reason, created_by, created_at
     FROM closures
    ORDER BY start_date ASC, end_date ASC, id ASC`
);

const listOverlappingStmt = db.prepare(
  `SELECT id, start_date, end_date, reason
     FROM closures
    WHERE start_date <= ? AND end_date >= ?
    ORDER BY start_date ASC, end_date ASC, id ASC`
);

const isClosedStmt = db.prepare(
  `SELECT 1 AS closed FROM closures WHERE start_date <= ? AND end_date >= ? LIMIT 1`
);

const getByIdStmt = db.prepare(
  `SELECT id, start_date, end_date, reason, created_by, created_at FROM closures WHERE id = ?`
);

const insertStmt = db.prepare(
  `INSERT INTO closures (start_date, end_date, reason, created_by) VALUES (?, ?, ?, ?)`
);

const deleteStmt = db.prepare(`DELETE FROM closures WHERE id = ?`);

const countConflictsStmt = db.prepare(
  `SELECT COUNT(*) AS n FROM reservations
    WHERE status = 'confirmed' AND start_at < ? AND end_at > ?`
);

/**
 * Liste toutes les fermetures enregistrées.
 * @returns {Array<{id: number, start_date: string, end_date: string, reason: string|null, created_by: number|null, created_at: string}>}
 */
export function listClosures() {
  return listAllStmt.all();
}

/**
 * Liste les fermetures chevauchant l'intervalle `[fromDateKey, toDateKey]` (inclusif).
 * @param {string} fromDateKey Date de début (`YYYY-MM-DD`).
 * @param {string} toDateKey Date de fin (`YYYY-MM-DD`).
 * @returns {Array<{id: number, start_date: string, end_date: string, reason: string|null}>}
 */
export function listClosuresOverlapping(fromDateKey, toDateKey) {
  return listOverlappingStmt.all(toDateKey, fromDateKey);
}

/**
 * Indique si une date civile (`YYYY-MM-DD`, heure de Paris) est fermée.
 * @param {string} dateKey Date au format `YYYY-MM-DD`.
 * @returns {boolean}
 */
export function isDateClosed(dateKey) {
  return Boolean(isClosedStmt.get(dateKey, dateKey));
}

/**
 * Compte les réservations confirmées qui chevauchent la période `[startDateKey, endDateKey]` (inclusif, heure de Paris).
 * @param {string} startDateKey Date de début (`YYYY-MM-DD`).
 * @param {string} endDateKey Date de fin (`YYYY-MM-DD`).
 * @returns {number}
 */
export function countConfirmedReservationsBetween(startDateKey, endDateKey) {
  const [sy, sm, sd] = startDateKey.split('-').map(Number);
  const [ey, em, ed] = endDateKey.split('-').map(Number);
  const fromIso = parisLocalToUtcIso(sy, sm, sd, 0);
  const toIso = parisLocalToUtcIso(ey, em, ed + 1, 0);
  return Number(countConflictsStmt.get(toIso, fromIso)?.n) || 0;
}

/**
 * Crée une fermeture exceptionnelle (jour ponctuel si `endDate` est omis, ou période `[startDate, endDate]`).
 * @param {{startDate: string, endDate?: string|null, reason?: string|null, createdBy?: number|null}} input
 * @returns {{closure: object, conflicting_reservations: number}}
 */
export function createClosure({ startDate, endDate = null, reason = null, createdBy = null }) {
  const start = parseDateKey(startDate);
  const end = endDate ? parseDateKey(endDate) : start;
  if (end < start) throw fail('PERIODE_INVALIDE');
  const cleanReason = typeof reason === 'string' ? (reason.trim().slice(0, 120) || null) : null;
  const info = insertStmt.run(start, end, cleanReason, createdBy || null);
  const closure = getByIdStmt.get(info.lastInsertRowid);
  const conflicting_reservations = countConfirmedReservationsBetween(start, end);
  return { closure, conflicting_reservations };
}

/**
 * Supprime une fermeture par identifiant.
 * @param {number} id Identifiant de la fermeture.
 * @returns {boolean} `true` si une ligne a été supprimée.
 */
export function deleteClosure(id) {
  return deleteStmt.run(Number(id)).changes > 0;
}
