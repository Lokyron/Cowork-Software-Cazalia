import { db } from '../db.js';
import { fail } from './errors.js';
import { parisLocalToUtcIso } from './time.js';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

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

/**
 * Vérifie qu'une heure est au format `HH:MM` (00:00..23:59).
 * @param {unknown} raw Valeur à valider.
 * @returns {string} Heure validée (`HH:MM`).
 */
export function parseTimeKey(raw) {
  if (typeof raw !== 'string') throw fail('HORAIRE_INVALIDE');
  const m = TIME_RE.exec(raw.trim());
  if (!m) throw fail('HORAIRE_INVALIDE');
  return `${m[1]}:${m[2]}`;
}

/**
 * Convertit `HH:MM` en minutes depuis minuit.
 * @param {string} hm Heure au format `HH:MM`.
 * @returns {number}
 */
export function timeToMinutes(hm) {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

const CLOSURE_PUBLIC_SELECT = `
  SELECT c.id, c.start_date, c.end_date, c.kind, c.start_time, c.end_time,
         c.space_id, s.name AS space_name, s.color AS space_color,
         c.reason
    FROM closures c
    LEFT JOIN spaces s ON s.id = c.space_id`;

const CLOSURE_SELECT = `
  SELECT c.id, c.start_date, c.end_date, c.kind, c.start_time, c.end_time,
         c.space_id, s.name AS space_name, s.color AS space_color,
         c.reason, c.created_by, c.created_at
    FROM closures c
    LEFT JOIN spaces s ON s.id = c.space_id`;

const listAllStmt = db.prepare(
  `${CLOSURE_SELECT}
    ORDER BY c.start_date ASC, c.start_time ASC, c.end_date ASC, c.id ASC`
);

const listOverlappingStmt = db.prepare(
  `${CLOSURE_PUBLIC_SELECT}
    WHERE c.start_date <= ? AND c.end_date >= ?
    ORDER BY c.start_date ASC, c.start_time ASC, c.end_date ASC, c.id ASC`
);

const listUpcomingStmt = db.prepare(
  `${CLOSURE_SELECT}
    WHERE c.end_date >= ?
    ORDER BY c.start_date ASC, c.start_time ASC, c.end_date ASC, c.id ASC`
);

const getByIdStmt = db.prepare(`${CLOSURE_SELECT} WHERE c.id = ?`);

const insertStmt = db.prepare(
  `INSERT INTO closures (start_date, end_date, kind, start_time, end_time, space_id, reason, created_by)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
);

const deleteStmt = db.prepare(`DELETE FROM closures WHERE id = ?`);

/**
 * Liste toutes les fermetures et événements spéciaux enregistrés.
 */
export function listClosures() {
  return listAllStmt.all();
}

/**
 * Liste les fermetures/événements chevauchant l'intervalle `[fromDateKey, toDateKey]` (inclusif).
 */
export function listClosuresOverlapping(fromDateKey, toDateKey) {
  return listOverlappingStmt.all(toDateKey, fromDateKey);
}

/**
 * Liste les fermetures et événements spéciaux en cours ou à venir (`end_date >= fromDateKey`).
 */
export function listUpcomingClosures(fromDateKey) {
  return listUpcomingStmt.all(fromDateKey);
}

/**
 * Indique si un créneau `[startMin, endMin]` sur une date civile (`YYYY-MM-DD`, heure de Paris)
 * est bloqué par une fermeture ou un événement spécial applicable à `spaceId`.
 *
 * @param {string} dateKey Date au format `YYYY-MM-DD`.
 * @param {number} startMin Début en minutes depuis minuit.
 * @param {number} endMin Fin en minutes depuis minuit.
 * @param {number|null} [spaceId] Espace concerné (null = uniquement fermetures globales).
 * @returns {boolean}
 */
export function isSlotClosed(dateKey, startMin, endMin, spaceId = null) {
  const rows = listOverlappingStmt.all(dateKey, dateKey);
  for (const c of rows) {
    if (c.space_id !== null && c.space_id !== undefined) {
      if (spaceId === null || spaceId === undefined || Number(c.space_id) !== Number(spaceId)) {
        continue;
      }
    }
    if (!c.start_time || !c.end_time) return true;
    const cs = timeToMinutes(c.start_time);
    const ce = timeToMinutes(c.end_time);
    if (startMin < ce && endMin > cs) return true;
  }
  return false;
}

/**
 * Indique si une date civile (`YYYY-MM-DD`, heure de Paris) est fermée sur toute la journée
 * (ou par une fermeture globale). Conservée pour compatibilité.
 * @param {string} dateKey Date au format `YYYY-MM-DD`.
 * @returns {boolean}
 */
export function isDateClosed(dateKey) {
  return isSlotClosed(dateKey, 0, 24 * 60, null);
}

/**
 * Compte les réservations confirmées qui chevauchent la période (et éventuellement la plage horaire / l'espace).
 */
export function countConfirmedReservationsBetween(
  startDateKey,
  endDateKey,
  { startTime = null, endTime = null, spaceId = null } = {}
) {
  const spaceFilter = spaceId ? ` AND space_id = ?` : '';
  if (!startTime || !endTime) {
    const [sy, sm, sd] = startDateKey.split('-').map(Number);
    const [ey, em, ed] = endDateKey.split('-').map(Number);
    const fromIso = parisLocalToUtcIso(sy, sm, sd, 0);
    const toIso = parisLocalToUtcIso(ey, em, ed + 1, 0);
    const stmt = db.prepare(
      `SELECT COUNT(*) AS n FROM reservations WHERE status = 'confirmed' AND start_at < ? AND end_at > ?${spaceFilter}`
    );
    const args = spaceId ? [toIso, fromIso, spaceId] : [toIso, fromIso];
    return Number(stmt.get(...args)?.n) || 0;
  }

  const cs = timeToMinutes(startTime);
  const ce = timeToMinutes(endTime);
  const csH = Math.floor(cs / 60);
  const csM = cs % 60;
  const ceH = Math.floor(ce / 60);
  const ceM = ce % 60;

  const stmt = db.prepare(
    `SELECT id FROM reservations WHERE status = 'confirmed' AND start_at < ? AND end_at > ?${spaceFilter}`
  );
  const ids = new Set();
  const [sy, sm, sd] = startDateKey.split('-').map(Number);
  const [ey, em, ed] = endDateKey.split('-').map(Number);
  let cur = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  while (cur <= endMs) {
    const dt = new Date(cur);
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    const fromIso = parisLocalToUtcIso(y, m, d, csH, csM);
    const toIso = parisLocalToUtcIso(y, m, d, ceH, ceM);
    const args = spaceId ? [toIso, fromIso, spaceId] : [toIso, fromIso];
    for (const r of stmt.all(...args)) ids.add(r.id);
    cur += 86_400_000;
  }
  return ids.size;
}

/**
 * Crée une fermeture exceptionnelle ou un événement spécial.
 */
export function createClosure({
  startDate,
  endDate = null,
  kind = 'closure',
  startTime = null,
  endTime = null,
  spaceId = null,
  reason = null,
  createdBy = null,
}) {
  const start = parseDateKey(startDate);
  const end = endDate ? parseDateKey(endDate) : start;
  if (end < start) throw fail('PERIODE_INVALIDE');

  const cleanKind = kind === 'special_event' ? 'special_event' : 'closure';

  let cleanStartTime = null;
  let cleanEndTime = null;
  if (startTime || endTime) {
    if (!startTime || !endTime) throw fail('HORAIRE_INVALIDE');
    cleanStartTime = parseTimeKey(startTime);
    cleanEndTime = parseTimeKey(endTime);
    if (timeToMinutes(cleanEndTime) <= timeToMinutes(cleanStartTime)) {
      throw fail('HORAIRE_INVALIDE');
    }
  }

  let cleanSpaceId = null;
  if (spaceId !== null && spaceId !== undefined && spaceId !== '') {
    const sid = Number(spaceId);
    if (!Number.isInteger(sid) || sid < 1) throw fail('ESPACE_INTROUVABLE');
    const sp = db.prepare(`SELECT id FROM spaces WHERE id = ?`).get(sid);
    if (!sp) throw fail('ESPACE_INTROUVABLE');
    cleanSpaceId = sid;
  }

  const cleanReason = typeof reason === 'string' ? (reason.trim().slice(0, 120) || null) : null;
  const info = insertStmt.run(
    start,
    end,
    cleanKind,
    cleanStartTime,
    cleanEndTime,
    cleanSpaceId,
    cleanReason,
    createdBy || null
  );
  const closure = getByIdStmt.get(info.lastInsertRowid);
  const conflicting_reservations = countConfirmedReservationsBetween(start, end, {
    startTime: cleanStartTime,
    endTime: cleanEndTime,
    spaceId: cleanSpaceId,
  });
  return { closure, conflicting_reservations };
}

/**
 * Supprime une fermeture par identifiant.
 */
export function deleteClosure(id) {
  return deleteStmt.run(Number(id)).changes > 0;
}
