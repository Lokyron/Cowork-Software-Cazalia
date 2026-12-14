import { db } from '../db.js';
import { fail } from './errors.js';
import { spaceAvailability } from './booking.js';
import { ensureVoucherForReservation } from './unifi.js';
import { ensureAccessPinForReservation } from './unifiAccess.js';

export const TRASH_RETENTION_DAYS = 30;
const VALID_TYPES = new Set(['user', 'reservation', 'space', 'closure', 'promo', 'prospect']);

const insertTrashStmt = db.prepare(
  `INSERT INTO trash_items (entity_type, entity_id, label, subtitle, payload, deleted_by, deleted_at, expires_at)
   VALUES (@entity_type, @entity_id, @label, @subtitle, @payload, @deleted_by, @deleted_at, @expires_at)`
);
const getTrashById = db.prepare(`SELECT * FROM trash_items WHERE id = ?`);
const deleteTrashById = db.prepare(`DELETE FROM trash_items WHERE id = ?`);
const purgeExpiredStmt = db.prepare(`DELETE FROM trash_items WHERE expires_at <= ?`);
const clearAllStmt = db.prepare(`DELETE FROM trash_items`);

const getUserById = db.prepare(`SELECT * FROM users WHERE id = ?`);
const getUserByEmail = db.prepare(`SELECT id FROM users WHERE lower(email) = lower(?)`);
const getSpaceById = db.prepare(`SELECT id, name FROM spaces WHERE id = ?`);
const getReservationById = db.prepare(`SELECT id FROM reservations WHERE id = ?`);
const findTrashUserStmt = db.prepare(`SELECT id FROM trash_items WHERE entity_type = 'user' AND entity_id = ?`);
const insertEventStmt = db.prepare(
  `INSERT INTO reservation_events (reservation_id, event_type, actor_user_id, actor_role, details_json)
   VALUES (?, ?, ?, 'admin', ?)`
);

function tableColumns(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

function insertSnapshotRow(table, row, { preserveId = true } = {}) {
  const cols = tableColumns(table).filter((col) => {
    if (!preserveId && col === 'id') return false;
    return Object.prototype.hasOwnProperty.call(row, col);
  });
  const placeholders = cols.map((c) => `@${c}`).join(', ');
  const stmt = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`);
  const params = {};
  for (const c of cols) params[c] = row[c] === undefined ? null : row[c];
  const info = stmt.run(params);
  return Number(info.lastInsertRowid);
}

function sanitizeReservationSnapshot(r) {
  return {
    ...r,
    voucher_code: null,
    voucher_id: null,
    voucher_expires_at: null,
    access_pin: null,
    access_visitor_id: null,
    access_expires_at: null,
  };
}

/**
 * Enregistre un instantané d'élément supprimé dans la corbeille (rétention 30 jours).
 * @param {{ entityType: 'user'|'reservation'|'closure'|'promo'|'prospect', entityId: number, label: string, subtitle?: string|null, payload: object, deletedBy?: number|null }} params
 * @returns {number} Identifiant dans `trash_items`.
 */
export function moveToTrash({ entityType, entityId, label, subtitle = null, payload, deletedBy = null }) {
  if (!VALID_TYPES.has(entityType)) throw fail('CHAMPS_INVALIDES');
  const now = new Date();
  const expires = new Date(now.getTime() + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const info = insertTrashStmt.run({
    entity_type: entityType,
    entity_id: Number(entityId),
    label: String(label || `#${entityId}`),
    subtitle: subtitle ? String(subtitle) : null,
    payload: JSON.stringify(payload),
    deleted_by: deletedBy ?? null,
    deleted_at: now.toISOString(),
    expires_at: expires.toISOString(),
  });
  return Number(info.lastInsertRowid);
}

/**
 * Supprime les éléments dont la rétention de 30 jours est dépassée.
 * @returns {number} Nombre d'éléments purgés.
 */
export function purgeExpiredTrash() {
  return purgeExpiredStmt.run(new Date().toISOString()).changes;
}

/**
 * Liste les éléments présents dans la corbeille (après purge des éléments expirés).
 * @param {{ type?: string, q?: string }} [filters]
 */
export function listTrash({ type, q } = {}) {
  purgeExpiredTrash();
  const clauses = [];
  const params = [];
  if (type && VALID_TYPES.has(type)) {
    clauses.push(`entity_type = ?`);
    params.push(type);
  }
  if (q && String(q).trim()) {
    const like = `%${String(q).trim()}%`;
    clauses.push(`(label LIKE ? OR COALESCE(subtitle, '') LIKE ?)`);
    params.push(like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(
    `SELECT t.id, t.entity_type, t.entity_id, t.label, t.subtitle, t.deleted_by, t.deleted_at, t.expires_at,
            u.display_name AS deleted_by_name
       FROM trash_items t
       LEFT JOIN users u ON u.id = t.deleted_by
      ${where}
      ORDER BY t.deleted_at DESC, t.id DESC`
  ).all(...params);

  const nowMs = Date.now();
  return rows.map((r) => {
    const msLeft = Date.parse(r.expires_at) - nowMs;
    const daysRemaining = Math.max(0, Math.ceil(msLeft / (24 * 60 * 60 * 1000)));
    return {
      ...r,
      days_remaining: daysRemaining,
    };
  });
}

/**
 * Supprime définitivement un élément de la corbeille.
 * @param {number} trashId
 */
export function permanentlyDeleteTrashItem(trashId) {
  const row = getTrashById.get(Number(trashId));
  if (!row) throw fail('ELEMENT_INTROUVABLE');
  deleteTrashById.run(row.id);
}

/**
 * Vide intégralement la corbeille.
 * @returns {number} Nombre d'éléments supprimés.
 */
export function emptyTrash() {
  return clearAllStmt.run().changes;
}

/**
 * Restaure une réservation depuis son instantané.
 * Vérifie que l'utilisateur et l'espace existent et que le créneau n'a pas été repris.
 */
function restoreReservationRecord(r, actorId) {
  const user = getUserById.get(r.user_id);
  if (!user) {
    if (findTrashUserStmt.get(r.user_id)) {
      throw fail('UTILISATEUR_DANS_CORBEILLE', {
        details: "Le membre associé à cette réservation est aussi dans la corbeille : restaurez d'abord le membre.",
      });
    }
    throw fail('UTILISATEUR_INTROUVABLE', {
      details: "Le membre associé à cette réservation n'existe plus.",
    });
  }
  const space = getSpaceById.get(r.space_id);
  if (!space) {
    throw fail('ESPACE_INTROUVABLE', {
      details: "L'espace associé à cette réservation n'existe plus.",
    });
  }

  const seatsNeeded = Number(r.seats) || 1;
  if (r.status === 'confirmed') {
    const avail = spaceAvailability(r.space_id, r.start_at, r.end_at, { countHolds: false });
    if (avail.seats_left < seatsNeeded) {
      throw fail('CRENEAU_DEJA_REPRIS', {
        details: `Créneau déjà repris sur « ${space.name} » : ${avail.seats_left} place(s) disponible(s) pour ${seatsNeeded} demandée(s). Vous pouvez créer une nouvelle réservation en surbooking ou proposer un autre créneau au client.`,
      });
    }
  }

  const clean = sanitizeReservationSnapshot(r);
  const preserveId = !getReservationById.get(clean.id);
  const newId = insertSnapshotRow('reservations', clean, { preserveId });
  insertEventStmt.run(newId, 'restored', actorId ?? null, JSON.stringify({ from_trash: true }));
  return newId;
}

/**
 * Restaure un élément de la corbeille.
 * Pour une réservation confirmée à venir, régénère les codes Wi-Fi & contrôle d'accès UniFi.
 *
 * @param {number} trashId
 * @param {number | null} actorId
 * @returns {Promise<{ ok: true, entity_type: string, restored_id: number, warnings?: string[], codes?: { wifi: boolean, access: boolean } }>}
 */
export async function restoreTrashItem(trashId, actorId = null) {
  purgeExpiredTrash();
  const item = getTrashById.get(Number(trashId));
  if (!item) throw fail('ELEMENT_INTROUVABLE');
  if (Date.parse(item.expires_at) <= Date.now()) {
    deleteTrashById.run(item.id);
    throw fail('ELEMENT_EXPIRE');
  }

  let data;
  try {
    data = JSON.parse(item.payload);
  } catch {
    throw fail('CHAMPS_INVALIDES');
  }

  if (item.entity_type === 'reservation') {
    const r = data?.reservation || data;
    const restoredId = db.transaction(() => {
      const id = restoreReservationRecord(r, actorId);
      deleteTrashById.run(item.id);
      return id;
    })();

    let codes = { wifi: false, access: false };
    if (r.status === 'confirmed' && Date.parse(r.end_at) > Date.now()) {
      const [wifiRes, accessRes] = await Promise.allSettled([
        ensureVoucherForReservation(restoredId),
        ensureAccessPinForReservation(restoredId),
      ]);
      codes = {
        wifi: wifiRes.status === 'fulfilled' && Boolean(wifiRes.value?.code),
        access: accessRes.status === 'fulfilled' && Boolean(accessRes.value?.pin),
      };
    }
    return { ok: true, entity_type: 'reservation', restored_id: restoredId, codes };
  }

  if (item.entity_type === 'user') {
    const u = data?.user || data;
    const userReservations = Array.isArray(data?.reservations) ? data.reservations : [];
    if (getUserByEmail.get(u.email)) {
      throw fail('EMAIL_DEJA_PRIS', {
        details: `Un autre compte utilise déjà l'adresse ${u.email}.`,
      });
    }

    const futureConfirmedIds = [];
    const warnings = [];
    const restoredUserId = db.transaction(() => {
      const preserveUserId = !getUserById.get(u.id);
      const newUserId = insertSnapshotRow('users', u, { preserveId: preserveUserId });
      for (const r of userReservations) {
        try {
          const newResId = restoreReservationRecord({ ...r, user_id: newUserId }, actorId);
          if (r.status === 'confirmed' && Date.parse(r.end_at) > Date.now()) {
            futureConfirmedIds.push(newResId);
          }
        } catch (err) {
          warnings.push(`Réservation #${r.id} non restaurée : ${err.details || err.code}`);
        }
      }
      deleteTrashById.run(item.id);
      return newUserId;
    })();

    for (const resId of futureConfirmedIds) {
      await Promise.allSettled([
        ensureVoucherForReservation(resId),
        ensureAccessPinForReservation(resId),
      ]);
    }
    return { ok: true, entity_type: 'user', restored_id: restoredUserId, warnings };
  }

  if (item.entity_type === 'closure') {
    const c = data?.closure || data;
    const dup = db.prepare(`SELECT id FROM closures WHERE start_date = ? AND end_date = ?`).get(c.start_date, c.end_date);
    if (dup) throw fail('FERMETURE_EXISTANTE');
    const restoredId = db.transaction(() => {
      const preserveId = !db.prepare(`SELECT id FROM closures WHERE id = ?`).get(c.id);
      const id = insertSnapshotRow('closures', c, { preserveId });
      deleteTrashById.run(item.id);
      return id;
    })();
    return { ok: true, entity_type: 'closure', restored_id: restoredId };
  }

  if (item.entity_type === 'promo') {
    const p = data?.promo || data;
    const dup = db.prepare(`SELECT id FROM promo_codes WHERE lower(code) = lower(?)`).get(p.code);
    if (dup) throw fail('PROMO_DEJA_EXISTANT');
    const restoredId = db.transaction(() => {
      const preserveId = !db.prepare(`SELECT id FROM promo_codes WHERE id = ?`).get(p.id);
      const id = insertSnapshotRow('promo_codes', p, { preserveId });
      deleteTrashById.run(item.id);
      return id;
    })();
    return { ok: true, entity_type: 'promo', restored_id: restoredId };
  }

  if (item.entity_type === 'prospect') {
    const pr = data?.prospect || data;
    const restoredId = db.transaction(() => {
      const preserveId = !db.prepare(`SELECT id FROM prospects WHERE id = ?`).get(pr.id);
      const id = insertSnapshotRow('prospects', pr, { preserveId });
      deleteTrashById.run(item.id);
      return id;
    })();
    return { ok: true, entity_type: 'prospect', restored_id: restoredId };
  }

  if (item.entity_type === 'space') {
    const s = data?.space || data;
    const spaceReservations = Array.isArray(data?.reservations) ? data.reservations : [];
    const dup = db.prepare(`SELECT id FROM spaces WHERE lower(name) = lower(?)`).get(s.name);
    if (dup) throw fail('ESPACE_DEJA_EXISTANT');

    const warnings = [];
    const restoredSpaceId = db.transaction(() => {
      const preserveSpaceId = !db.prepare(`SELECT id FROM spaces WHERE id = ?`).get(s.id);
      const newSpaceId = insertSnapshotRow('spaces', s, { preserveId: preserveSpaceId });
      for (const r of spaceReservations) {
        try {
          restoreReservationRecord({ ...r, space_id: newSpaceId }, actorId);
        } catch (err) {
          warnings.push(`Réservation #${r.id} non restaurée : ${err.details || err.code}`);
        }
      }
      deleteTrashById.run(item.id);
      return newSpaceId;
    })();
    return { ok: true, entity_type: 'space', restored_id: restoredSpaceId, warnings };
  }

  throw fail('CHAMPS_INVALIDES');
}
