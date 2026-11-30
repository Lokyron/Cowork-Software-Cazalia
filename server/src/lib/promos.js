// Codes promotionnels internes (sans synchronisation ni dépendance Stripe).
//
// Les codes sont créés, modifiés et supprimés directement dans l'application,
// avec restrictions par type d'espace, durée, cumul abonnement, fenêtre de
// validité et limites d'utilisation globale / par utilisateur.

import { db } from '../db.js';
import { fail } from './errors.js';
import { parisLocalToUtcIso, parisMinutes, toUtcIso } from './time.js';

export const VALID_SPACES = ['open_space', 'meeting_room', 'private_office'];
export const VALID_DURATIONS = ['hour', 'half_day', 'full_day'];
export const VALID_DISCOUNT_TYPES = ['percentage', 'fixed_amount'];

export const SPACE_CATEGORY_MAP = {
  OPEN_SPACE: 'open_space',
  MEETING_ROOM: 'meeting_room',
  PRIVATE_OFFICE: 'private_office',
  open_space: 'open_space',
  meeting_room: 'meeting_room',
  private_office: 'private_office',
};

export const DURATION_MAP = {
  heure: 'hour',
  hour: 'hour',
  demi_journee: 'half_day',
  half_day: 'half_day',
  journee: 'full_day',
  full_day: 'full_day',
};

const SPACE_LABELS = {
  open_space: 'Open space',
  meeting_room: 'Salle de réunion',
  private_office: 'Bureau privé',
};

const DURATION_LABELS = {
  hour: "à l'heure",
  half_day: 'en demi-journée',
  full_day: 'à la journée',
};

// ── Requêtes préparées ────────────────────────────────────────────────────────
const listStmt = db.prepare(
  `SELECT p.*,
          (SELECT COUNT(*) FROM promo_code_usages u WHERE u.promo_code_id = p.id) AS used_count
     FROM promo_codes p
    ORDER BY p.created_at DESC, p.id DESC`
);

const getByIdWithCountStmt = db.prepare(
  `SELECT p.*,
          (SELECT COUNT(*) FROM promo_code_usages u WHERE u.promo_code_id = p.id) AS used_count
     FROM promo_codes p
    WHERE p.id = ?`
);

const getByCodeCiWithCountStmt = db.prepare(
  `SELECT p.*,
          (SELECT COUNT(*) FROM promo_code_usages u WHERE u.promo_code_id = p.id) AS used_count
     FROM promo_codes p
    WHERE UPPER(p.code) = UPPER(?)`
);

const getRawByIdStmt = db.prepare(`SELECT * FROM promo_codes WHERE id = ?`);
const codeExistsCiStmt = db.prepare(`SELECT id FROM promo_codes WHERE UPPER(code) = UPPER(?)`);
const codeExistsOtherCiStmt = db.prepare(`SELECT id FROM promo_codes WHERE UPPER(code) = UPPER(?) AND id <> ?`);

const insertPromoStmt = db.prepare(
  `INSERT INTO promo_codes (
     code, is_active, discount_type, discount_value,
     applicable_spaces, applicable_durations, stackable_with_subscription,
     valid_from, valid_until, max_total_uses, max_uses_per_user
   ) VALUES (
     @code, @is_active, @discount_type, @discount_value,
     @applicable_spaces, @applicable_durations, @stackable_with_subscription,
     @valid_from, @valid_until, @max_total_uses, @max_uses_per_user
   )`
);

const updatePromoStmt = db.prepare(
  `UPDATE promo_codes SET
     code = @code,
     is_active = @is_active,
     discount_type = @discount_type,
     discount_value = @discount_value,
     applicable_spaces = @applicable_spaces,
     applicable_durations = @applicable_durations,
     stackable_with_subscription = @stackable_with_subscription,
     valid_from = @valid_from,
     valid_until = @valid_until,
     max_total_uses = @max_total_uses,
     max_uses_per_user = @max_uses_per_user,
     updated_at = datetime('now')
   WHERE id = @id`
);

const countUserUsagesStmt = db.prepare(
  `SELECT COUNT(*) AS n FROM promo_code_usages WHERE promo_code_id = ? AND user_id = ?`
);

const insertUsageStmt = db.prepare(
  `INSERT INTO promo_code_usages (promo_code_id, user_id, booking_id, order_id, discount_applied)
   VALUES (@promo_code_id, @user_id, @booking_id, @order_id, @discount_applied)`
);

// ── Helpers de normalisation & d'hydratation ──────────────────────────────────
export function normalizeSpaceType(val) {
  if (val == null || val === '') return null;
  const key = String(val).trim();
  return SPACE_CATEGORY_MAP[key] || SPACE_CATEGORY_MAP[key.toUpperCase()] || SPACE_CATEGORY_MAP[key.toLowerCase()] || null;
}

export function normalizeDuration(val) {
  if (val == null || val === '') return null;
  const key = String(val).trim().toLowerCase();
  return DURATION_MAP[key] || null;
}

function parseJsonArray(raw) {
  if (raw == null || raw === '') return null;
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function hydratePromo(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    is_active: !!row.is_active,
    discount_type: row.discount_type,
    discount_value: row.discount_value,
    applicable_spaces: parseJsonArray(row.applicable_spaces),
    applicable_durations: parseJsonArray(row.applicable_durations),
    stackable_with_subscription: !!row.stackable_with_subscription,
    valid_from: row.valid_from || null,
    valid_until: row.valid_until || null,
    max_total_uses: row.max_total_uses ?? null,
    max_uses_per_user: row.max_uses_per_user ?? null,
    used_count: Number(row.used_count ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at || null,
  };
}

function parseBool(val) {
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === 'false' || s === '0' || s === '') return false;
    if (s === 'true' || s === '1') return true;
  }
  return Boolean(val);
}

function normalizeCode(raw) {
  const code = String(raw ?? '').trim().toUpperCase();
  if (!code || code.length > 64) {
    throw fail('CHAMPS_INVALIDES', { message: 'Le code promo est requis (1 à 64 caractères).' });
  }
  return code;
}

function normalizeEnumArray(raw, mapper, allowedValues, errorMessage) {
  if (raw === null || raw === undefined || raw === '') return null;
  let arr = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      throw fail('CHAMPS_INVALIDES', { message: errorMessage });
    }
  }
  if (!Array.isArray(arr)) throw fail('CHAMPS_INVALIDES', { message: errorMessage });
  if (arr.length === 0) return null;
  const out = [];
  for (const item of arr) {
    const mapped = mapper(item);
    if (!mapped || !allowedValues.includes(mapped)) {
      throw fail('CHAMPS_INVALIDES', { message: errorMessage });
    }
    if (!out.includes(mapped)) out.push(mapped);
  }
  return JSON.stringify(out);
}

function normalizeOptionalPositiveInt(raw, fieldLabel) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw fail('CHAMPS_INVALIDES', { message: `${fieldLabel} doit être un entier positif ou vide.` });
  }
  return n;
}

function assertValidCalendarDate(year, month, day) {
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    throw fail('DATE_INVALIDE', { message: 'Date invalide.' });
  }
}

function parsePromoDate(raw, bound) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date) return toUtcIso(raw);
  const s = String(raw).trim();
  if (!s) return null;

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly.map(Number);
    assertValidCalendarDate(y, mo, d);
    return parisLocalToUtcIso(y, mo, d, bound === 'until' ? 1440 : 0);
  }

  const localDt = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (localDt) {
    const [, y, mo, d, h, min, sec = 0] = localDt.map(Number);
    assertValidCalendarDate(y, mo, d);
    if (h > 23 || min > 59 || sec > 59) throw fail('DATE_INVALIDE', { message: 'Heure invalide.' });
    const baseIso = parisLocalToUtcIso(y, mo, d, h * 60 + min);
    return sec ? new Date(Date.parse(baseIso) + sec * 1000).toISOString() : baseIso;
  }

  return toUtcIso(s);
}

function validateDiscountPair(discountType, rawValue) {
  if (!VALID_DISCOUNT_TYPES.includes(discountType)) {
    throw fail('CHAMPS_INVALIDES', { message: 'Type de remise invalide (percentage ou fixed_amount).' });
  }
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value <= 0) {
    throw fail('CHAMPS_INVALIDES', { message: 'La valeur de remise doit être un entier strictement positif.' });
  }
  if (discountType === 'percentage' && (value < 1 || value > 100)) {
    throw fail('CHAMPS_INVALIDES', { message: 'Un pourcentage de remise doit être compris entre 1 et 100.' });
  }
  return value;
}

function validateDateWindow(validFrom, validUntil) {
  if (validFrom && validUntil && Date.parse(validUntil) <= Date.parse(validFrom)) {
    throw fail('CHAMPS_INVALIDES', { message: 'La date de fin doit être postérieure à la date de début.' });
  }
}

function formatParisActivation(iso) {
  const d = new Date(iso);
  if (parisMinutes(iso) === 0) {
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric',
    }).format(d);
  }
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(d);
}

// ── CRUD interne ──────────────────────────────────────────────────────────────

/**
 * Liste tous les codes promo triés par date de création décroissante,
 * enrichis du compteur d'utilisations `used_count` et des tableaux JSON parsés.
 * @returns {object[]}
 */
export function listPromos() {
  return listStmt.all().map(hydratePromo);
}

/**
 * Récupère un code promo par son identifiant, ou `null` s'il n'existe pas.
 * @param {number} id
 * @returns {object|null}
 */
export function getPromoById(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return null;
  return hydratePromo(getByIdWithCountStmt.get(numId));
}

/**
 * Récupère un code promo par son libellé (insensible à la casse), ou `null`.
 * @param {string} code
 * @returns {object|null}
 */
export function getPromoByCode(code) {
  const wanted = String(code ?? '').trim();
  if (!wanted) return null;
  return hydratePromo(getByCodeCiWithCountStmt.get(wanted));
}

/**
 * Crée un nouveau code promotionnel interne.
 * @param {object} input
 * @returns {object} Code promo créé (hydraté).
 */
export function createPromo(input = {}) {
  const code = normalizeCode(input.code);
  if (codeExistsCiStmt.get(code)) {
    throw fail('PROMO_DEJA_EXISTANT', { message: 'Ce code promo existe déjà.' });
  }
  const discountType = input.discount_type;
  const discountValue = validateDiscountPair(discountType, input.discount_value);
  const applicableSpaces = normalizeEnumArray(
    input.applicable_spaces,
    normalizeSpaceType,
    VALID_SPACES,
    'Espaces applicables invalides.',
  );
  const applicableDurations = normalizeEnumArray(
    input.applicable_durations,
    normalizeDuration,
    VALID_DURATIONS,
    'Durées applicables invalides.',
  );
  const stackable = input.stackable_with_subscription !== undefined
    ? (parseBool(input.stackable_with_subscription) ? 1 : 0)
    : 0;
  const isActive = input.is_active !== undefined ? (parseBool(input.is_active) ? 1 : 0) : 1;
  const validFrom = parsePromoDate(input.valid_from, 'from');
  const validUntil = parsePromoDate(input.valid_until, 'until');
  validateDateWindow(validFrom, validUntil);
  const maxTotalUses = normalizeOptionalPositiveInt(input.max_total_uses, 'Le nombre maximal d’utilisations');
  const maxUsesPerUser = normalizeOptionalPositiveInt(input.max_uses_per_user, 'La limite par utilisateur');

  const info = insertPromoStmt.run({
    code,
    is_active: isActive,
    discount_type: discountType,
    discount_value: discountValue,
    applicable_spaces: applicableSpaces,
    applicable_durations: applicableDurations,
    stackable_with_subscription: stackable,
    valid_from: validFrom,
    valid_until: validUntil,
    max_total_uses: maxTotalUses,
    max_uses_per_user: maxUsesPerUser,
  });
  return getPromoById(Number(info.lastInsertRowid));
}

/**
 * Met à jour un code promotionnel existant (champs fournis uniquement + `updated_at`).
 * @param {number} id
 * @param {object} input
 * @returns {object} Code promo mis à jour (hydraté).
 * @throws {Error} `PROMO_INTROUVABLE`, `PROMO_DEJA_EXISTANT`, `CHAMPS_INVALIDES`, `DATE_INVALIDE`.
 */
export function updatePromo(id, input = {}) {
  const numId = Number(id);
  const existing = Number.isInteger(numId) && numId > 0 ? getRawByIdStmt.get(numId) : null;
  if (!existing) throw fail('PROMO_INTROUVABLE', { message: 'Code promo introuvable.' });

  const code = input.code !== undefined ? normalizeCode(input.code) : existing.code;
  if (codeExistsOtherCiStmt.get(code, existing.id)) {
    throw fail('PROMO_DEJA_EXISTANT', { message: 'Ce code promo existe déjà.' });
  }

  const discountType = input.discount_type !== undefined ? input.discount_type : existing.discount_type;
  const rawDiscountValue = input.discount_value !== undefined ? input.discount_value : existing.discount_value;
  const discountValue = validateDiscountPair(discountType, rawDiscountValue);

  const applicableSpaces = input.applicable_spaces !== undefined
    ? normalizeEnumArray(
        input.applicable_spaces,
        normalizeSpaceType,
        VALID_SPACES,
        'Espaces applicables invalides.',
      )
    : existing.applicable_spaces;
  const applicableDurations = input.applicable_durations !== undefined
    ? normalizeEnumArray(
        input.applicable_durations,
        normalizeDuration,
        VALID_DURATIONS,
        'Durées applicables invalides.',
      )
    : existing.applicable_durations;

  const stackable = input.stackable_with_subscription !== undefined
    ? (parseBool(input.stackable_with_subscription) ? 1 : 0)
    : existing.stackable_with_subscription;
  const isActive = input.is_active !== undefined
    ? (parseBool(input.is_active) ? 1 : 0)
    : existing.is_active;

  const validFrom = input.valid_from !== undefined
    ? parsePromoDate(input.valid_from, 'from')
    : existing.valid_from;
  const validUntil = input.valid_until !== undefined
    ? parsePromoDate(input.valid_until, 'until')
    : existing.valid_until;
  validateDateWindow(validFrom, validUntil);

  const maxTotalUses = input.max_total_uses !== undefined
    ? normalizeOptionalPositiveInt(input.max_total_uses, 'Le nombre maximal d’utilisations')
    : existing.max_total_uses;
  const maxUsesPerUser = input.max_uses_per_user !== undefined
    ? normalizeOptionalPositiveInt(input.max_uses_per_user, 'La limite par utilisateur')
    : existing.max_uses_per_user;

  updatePromoStmt.run({
    id: existing.id,
    code,
    is_active: isActive,
    discount_type: discountType,
    discount_value: discountValue,
    applicable_spaces: applicableSpaces,
    applicable_durations: applicableDurations,
    stackable_with_subscription: stackable,
    valid_from: validFrom,
    valid_until: validUntil,
    max_total_uses: maxTotalUses,
    max_uses_per_user: maxUsesPerUser,
  });
  return getPromoById(existing.id);
}

const deletePromoTx = db.transaction((numId) => {
  const existing = getRawByIdStmt.get(numId);
  if (!existing) throw fail('PROMO_INTROUVABLE', { message: 'Code promo introuvable.' });
  db.prepare(`UPDATE reservation_orders SET promo_id = NULL WHERE promo_id = ?`).run(existing.id);
  db.prepare(`DELETE FROM promo_codes WHERE id = ?`).run(existing.id);
  return { deleted: true, id: existing.id };
});

/**
 * Supprime un code promotionnel par son identifiant.
 * @param {number} id
 * @returns {{deleted:true, id:number}}
 * @throws {Error} `PROMO_INTROUVABLE`.
 */
export function deletePromo(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    throw fail('PROMO_INTROUVABLE', { message: 'Code promo introuvable.' });
  }
  return deletePromoTx(numId);
}

// ── Validation & Calcul de remise sur articles ────────────────────────────────

function normalizeItem(it) {
  const spaceType = normalizeSpaceType(
    it?.space_category ?? it?.spaceCategory ?? it?.spaceType ?? it?.space_type ?? it?.category,
  );
  const duration = normalizeDuration(
    it?.tarif_type ?? it?.tarifType ?? it?.duration,
  );
  const priceCents = Math.max(0, Math.round(Number(it?.price_cents ?? it?.priceCents ?? it?.cents ?? it?.cost ?? 0) || 0));
  const baseCents = Math.max(0, Math.round(Number(it?.base_cents ?? it?.baseCents ?? priceCents) || 0));
  const subDiscountCents = Math.max(
    0,
    Math.round(Number(it?.subscriber_discount_cents ?? it?.subscriberDiscountCents ?? 0) || 0),
  );
  const hasSubDiscount = Boolean(
    it?.hasSubscriberDiscount
    || it?.has_subscriber_discount
    || subDiscountCents > 0
    || baseCents > priceCents,
  );
  return { spaceType, duration, priceCents, baseCents, subDiscountCents, hasSubDiscount };
}

function itemMatchesScope(item, applicableSpaces, applicableDurations) {
  if (applicableSpaces?.length && (!item.spaceType || !applicableSpaces.includes(item.spaceType))) {
    return false;
  }
  if (applicableDurations?.length && (!item.duration || !applicableDurations.includes(item.duration))) {
    return false;
  }
  return true;
}

function buildNonApplicableMessage(promo, hasPaidItems) {
  if (!hasPaidItems) {
    return 'Votre sélection ne contient aucune ligne payante sur laquelle appliquer ce code promo.';
  }
  const spaces = promo.applicable_spaces?.length
    ? promo.applicable_spaces.map((s) => SPACE_LABELS[s] || s).join(', ')
    : null;
  const durations = promo.applicable_durations?.length
    ? promo.applicable_durations.map((d) => DURATION_LABELS[d] || d).join(', ')
    : null;
  if (spaces && durations) return `Ce code n'est valable que sur : ${spaces} ${durations}.`;
  if (spaces) return `Ce code n'est valable que sur : ${spaces}.`;
  if (durations) {
    return promo.applicable_durations.length === 1
      ? `Ce code n'est valable que pour les réservations ${durations}.`
      : `Ce code n'est valable que pour les durées : ${durations}.`;
  }
  return "Ce code promo n'est pas applicable à votre sélection.";
}

/**
 * Valide un code promo interne pour un utilisateur et une liste d'articles donnés.
 *
 * @param {object} p
 * @param {string} p.code Code saisi par le client.
 * @param {number|null} [p.userId] Membre qui utilise le code.
 * @param {Array<object>} p.items Lignes du panier / de la réservation.
 * @returns {object} Objet promo hydraté et validé.
 * @throws {Error} `PROMO_INTROUVABLE`, `PROMO_INACTIVE`, `PROMO_PAS_ENCORE_ACTIF`,
 *         `PROMO_EXPIREE`, `PROMO_EPUISE`, `PROMO_DEJA_UTILISE`,
 *         `PROMO_NON_CUMULABLE`, `PROMO_NON_APPLICABLE`.
 */
export function validatePromoForItems({ code, userId = null, items = [] }) {
  const wanted = String(code ?? '').trim();
  if (!wanted) {
    throw fail('PROMO_INTROUVABLE', { message: 'Code promo introuvable.', details: 'Code promo introuvable.' });
  }
  const promo = hydratePromo(getByCodeCiWithCountStmt.get(wanted));
  if (!promo) {
    throw fail('PROMO_INTROUVABLE', { message: 'Code promo introuvable.', details: 'Code promo introuvable.' });
  }
  if (!promo.is_active) {
    const msg = "Ce code promo n'est plus actif.";
    throw fail('PROMO_INACTIVE', { message: msg, details: msg });
  }
  const nowMs = Date.now();
  if (promo.valid_from && Date.parse(promo.valid_from) > nowMs) {
    const msg = `Ce code promo ne sera valable qu'à partir du ${formatParisActivation(promo.valid_from)}.`;
    throw fail('PROMO_PAS_ENCORE_ACTIF', { message: msg, details: msg, valid_from: promo.valid_from });
  }
  if (promo.valid_until && Date.parse(promo.valid_until) <= nowMs) {
    const msg = 'Ce code promo a expiré.';
    throw fail('PROMO_EXPIREE', { message: msg, details: msg, valid_until: promo.valid_until });
  }
  if (promo.max_total_uses != null && promo.used_count >= promo.max_total_uses) {
    const msg = "Ce code promo a atteint sa limite maximale d'utilisations.";
    throw fail('PROMO_EPUISE', { message: msg, details: msg });
  }
  if (userId != null && promo.max_uses_per_user != null) {
    const userUses = countUserUsagesStmt.get(promo.id, userId).n;
    if (userUses >= promo.max_uses_per_user) {
      const msg = "Vous avez déjà atteint la limite d'utilisation de ce code promo.";
      throw fail('PROMO_DEJA_UTILISE', { message: msg, details: msg });
    }
  }

  const normalizedItems = (Array.isArray(items) ? items : []).map(normalizeItem);
  const paidItems = normalizedItems.filter((it) => it.priceCents > 0);
  if (paidItems.length === 0) {
    const msg = buildNonApplicableMessage(promo, false);
    throw fail('PROMO_NON_APPLICABLE', { message: msg, details: msg });
  }

  const scopeMatchingPaid = paidItems.filter((it) =>
    itemMatchesScope(it, promo.applicable_spaces, promo.applicable_durations),
  );
  if (scopeMatchingPaid.length === 0) {
    const msg = buildNonApplicableMessage(promo, true);
    throw fail('PROMO_NON_APPLICABLE', { message: msg, details: msg });
  }

  const eligiblePaid = promo.stackable_with_subscription
    ? scopeMatchingPaid
    : scopeMatchingPaid.filter((it) => !it.hasSubDiscount);
  if (eligiblePaid.length === 0) {
    const msg = "Ce code promo n'est pas cumulable avec votre remise abonné.";
    throw fail('PROMO_NON_CUMULABLE', { message: msg, details: msg });
  }

  return promo;
}

/**
 * Calcule la remise exacte en centimes uniquement sur les lignes éligibles
 * (plafonnée au sous-total éligible) et ventile sur chaque ligne selon la
 * méthode du plus fort reste pour garantir `sum(perItemDiscounts) === totalDiscount`.
 *
 * @param {object} promo Objet promo (hydraté ou brut).
 * @param {Array<object>} items Lignes du panier.
 * @returns {{totalDiscount:number, perItemDiscounts:number[]}}
 */
export function computeDiscountForItems(promo, items = []) {
  const list = Array.isArray(items) ? items : [];
  const perItemDiscounts = list.map(() => 0);
  if (!promo || !list.length) return { totalDiscount: 0, perItemDiscounts };

  const applicableSpaces = parseJsonArray(promo.applicable_spaces);
  const applicableDurations = parseJsonArray(promo.applicable_durations);
  const stackable = Boolean(promo.stackable_with_subscription);

  const eligibleEntries = [];
  list.forEach((raw, idx) => {
    const it = normalizeItem(raw);
    if (it.priceCents <= 0) return;
    if (!itemMatchesScope(it, applicableSpaces, applicableDurations)) return;
    if (!stackable && it.hasSubDiscount) return;
    eligibleEntries.push({ idx, priceCents: it.priceCents });
  });

  const eligibleSubtotal = eligibleEntries.reduce((sum, e) => sum + e.priceCents, 0);
  if (eligibleSubtotal <= 0) return { totalDiscount: 0, perItemDiscounts };

  const rawDiscount = promo.discount_type === 'percentage'
    ? Math.round((eligibleSubtotal * promo.discount_value) / 100)
    : Number(promo.discount_value) || 0;
  const totalDiscount = Math.max(0, Math.min(rawDiscount, eligibleSubtotal));
  if (totalDiscount === 0) return { totalDiscount: 0, perItemDiscounts };

  // Répartition proportionnelle au centime près (Hamilton / plus fort reste).
  const shares = eligibleEntries.map((e) => {
    const exact = (e.priceCents * totalDiscount) / eligibleSubtotal;
    const floor = Math.floor(exact);
    return { idx: e.idx, priceCents: e.priceCents, floor, frac: exact - floor };
  });
  let distributed = 0;
  for (const s of shares) {
    perItemDiscounts[s.idx] = s.floor;
    distributed += s.floor;
  }
  let remainder = totalDiscount - distributed;
  if (remainder > 0) {
    const byFrac = [...shares].sort((a, b) => b.frac - a.frac);
    for (const s of byFrac) {
      if (remainder <= 0) break;
      if (perItemDiscounts[s.idx] < s.priceCents) {
        perItemDiscounts[s.idx] += 1;
        remainder -= 1;
      }
    }
  }

  return { totalDiscount, perItemDiscounts };
}

/**
 * Enregistre une utilisation effective d'un code promo dans `promo_code_usages`.
 *
 * @param {{promoCodeId:number, userId:number, bookingId?:number|null, orderId?:number|null, discountApplied?:number}} p
 * @returns {number|bigint|null} Identifiant de la ligne créée, ou `null` si incomplet.
 */
export function recordPromoUsage({ promoCodeId, userId, bookingId = null, orderId = null, discountApplied = 0 }) {
  if (!promoCodeId || !userId) return null;
  const info = insertUsageStmt.run({
    promo_code_id: promoCodeId,
    user_id: userId,
    booking_id: bookingId ?? null,
    order_id: orderId ?? null,
    discount_applied: Math.max(0, Math.round(Number(discountApplied) || 0)),
  });
  return info.lastInsertRowid;
}
