// Moteur de prix « modèle éco. hybride » (refonte).
//
// Le prix d'une réservation ne dépend plus seulement de l'espace : il dépend de
// la CATÉGORIE de l'espace (Open Space / Salle de réunion) ET de l'ABONNEMENT de
// l'utilisateur. Trois modes de couverture :
//   • STRIPE_ONE_OFF         : payé à l'acte (CB).
//   • SUBSCRIPTION_QUOTA     : couvert par le quota mensuel Essentiel (décompte).
//   • SUBSCRIPTION_UNLIMITED : inclus illimité (Confort/Premium selon l'espace).
//
// Règles (cf. grille config.pricing) :
//   Open Space      : demi-journée / journée UNIQUEMENT (pas d'horaire).
//     - sans abo / Essentiel hors quota → ponctuel (12 € / 20 €)
//     - Essentiel avec quota            → 0 € (décompte 0,5 / 1 jour sur 12)
//     - Confort / Premium               → 0 € illimité
//   Bureau privé : demi-journée / journée, tarif = colonnes de l'espace, toujours
//     payé à l'acte (jamais inclus dans un abonnement, aucun quota).
//   Salle de réunion : heure / demi-journée / journée.
//     - sans abo / Essentiel            → plein tarif (20 / 35 / 50 €)
//     - Confort                         → −50 %
//     - Premium                         → 0 € illimité

import { db } from '../db.js';
import { config } from '../config.js';
import { fail } from './errors.js';
import { billedHours } from './time.js';
import { slotMatchesForfait } from './booking.js';
import { expireAdminSubscriptionIfDue, refreshAdminMonthlyQuotaIfDue } from './subscriptions.js';
import {
  validatePromoForItems,
  computeDiscountForItems,
  normalizeSpaceType,
  normalizeDuration,
} from './promos.js';

export const TIERS = ['NONE', 'ESSENTIEL', 'CONFORT', 'PREMIUM'];
export const CATEGORIES = ['OPEN_SPACE', 'MEETING_ROOM', 'CONFIDENTIAL', 'PRIVATE_OFFICE'];

// Un abonnement « past_due » (paiement de renouvellement en échec mais pas encore
// résilié par Stripe) conserve ses avantages pendant la période de relance :
// Stripe finira par résilier (customer.subscription.deleted) si l'échec persiste.
function entitled(user) {
  const st = user?.subscription_status;
  if (st !== 'active' && st !== 'past_due') return false;
  // Un abonnement offert par l'admin avec une date d'échéance n'ouvre plus droit
  // aux avantages dès que l'échéance est dépassée (même avant nettoyage paresseux).
  if (user?.subscription_source === 'admin' && user?.current_period_end) {
    const endMs = Date.parse(user.current_period_end);
    if (Number.isFinite(endMs) && endMs <= Date.now()) return false;
  }
  return true;
}
function tierOf(user) {
  return entitled(user) && TIERS.includes(user?.subscription_tier) ? user.subscription_tier : 'NONE';
}

/** Jours de quota consommés par un type de tarif Open Space. */
export function quotaDaysForTarif(tarifType) {
  if (tarifType === 'demi_journee') return 0.5;
  if (tarifType === 'journee') return 1;
  return 0;
}

/** Catégorie métier d'un espace (null si non catégorisé). */
export function spaceCategory(space) {
  return space?.category || null;
}

/**
 * Un espace est-il réservable en ligne ? Fondé sur la colonne `online_bookable`.
 * Repli sur la catégorie (ancien comportement) si la propriété est absente de
 * l'objet : certains appels passent un espace partiellement chargé.
 */
export function isOnlineBookable(space) {
  if (space && space.online_bookable != null) return Number(space.online_bookable) === 1;
  const cat = spaceCategory(space);
  return cat === 'OPEN_SPACE' || cat === 'MEETING_ROOM';
}

// Somme des jours de quota déjà ENGAGÉS par les verrous de panier actifs de
// l'utilisateur (non expirés) : évite de « sur-réserver » le quota entre
// l'ajout au panier et le paiement.
const committedQuotaStmt = db.prepare(
  `SELECT COALESCE(SUM(quota_days), 0) AS d FROM reservation_holds
    WHERE user_id = ? AND expires_at > ? AND payment_method = 'SUBSCRIPTION_QUOTA'`
);
export function committedQuotaDays(userId) {
  if (!userId) return 0;
  return committedQuotaStmt.get(userId, new Date().toISOString()).d || 0;
}

// Charge le profil de tarification d'un utilisateur (lecture autoritaire du
// quota/abonnement en base - ne jamais se fier au snapshot de session pour le
// décompte). Met à jour l'expiration et le quota mensuel des abonnements admin.
const pricingUserStmt = db.prepare(
  `SELECT id, role, subscription_tier, subscription_status, subscription_source,
          current_period_start, current_period_end, open_space_quota_used, created_at
     FROM users WHERE id = ?`
);
export function loadPricingUser(userId) {
  if (!userId) return null;
  let user = pricingUserStmt.get(userId) || null;
  if (!user) return null;
  user = expireAdminSubscriptionIfDue(user);
  user = refreshAdminMonthlyQuotaIfDue(user);
  return user;
}

/** Quota Open Space restant pour un utilisateur Essentiel (jours). */
export function remainingQuota(user) {
  const total = config.pricing.ESSENTIEL_QUOTA_DAYS;
  const used = Number(user?.open_space_quota_used) || 0;
  return Math.max(0, total - used - committedQuotaDays(user?.id));
}

/**
 * Calcule le prix effectif d'un créneau selon l'espace et l'abonnement.
 *
 * @param {object} p
 * @param {object} p.user Utilisateur (subscription_tier/status, open_space_quota_used, id).
 * @param {object} p.space Ligne d'espace (doit porter `category`, `exclusive`, `capacity`).
 * @param {string} p.startIso Début (ISO/UTC).
 * @param {string} p.endIso Fin (ISO/UTC).
 * @param {number} [p.seats] Places demandées (inventaire).
 * @param {'heure'|'demi_journee'|'journee'} p.tarifType Type de tarif.
 * @returns {{cents:number, method:string, quotaDays:number, baseCents:number, discountLabel:string|null}}
 * @throws {Error} `ESPACE_NON_RESERVABLE`, `TARIF_INDISPONIBLE`, `CRENEAU_FORFAIT_INVALIDE`.
 */
export function effectivePricing({ user, space, startIso, endIso, seats = 1, tarifType = 'heure' }) {
  const cat = spaceCategory(space);
  if (!isOnlineBookable(space)) throw fail('ESPACE_NON_RESERVABLE');

  const units = space.exclusive ? 1 : Math.max(1, Number(seats) || 1);
  const tier = tierOf(user);

  // Validation du créneau forfaitaire pour demi-journée / journée (cohérent avec
  // config.forfaitSlots, exactement comme l'ancien priceCents).
  if (tarifType === 'demi_journee' || tarifType === 'journee') {
    if (!slotMatchesForfait(startIso, endIso, tarifType)) throw fail('CRENEAU_FORFAIT_INVALIDE');
  }

  if (cat === 'OPEN_SPACE') {
    if (tarifType !== 'demi_journee' && tarifType !== 'journee') throw fail('TARIF_INDISPONIBLE');
    const base = config.pricing.OPEN_SPACE[tarifType];
    if (base == null) throw fail('TARIF_INDISPONIBLE');
    const baseCents = base * units;
    if (tier === 'CONFORT' || tier === 'PREMIUM') {
      return { cents: 0, method: 'SUBSCRIPTION_UNLIMITED', quotaDays: 0, baseCents, discountLabel: 'Inclus' };
    }
    if (tier === 'ESSENTIEL') {
      const need = quotaDaysForTarif(tarifType);
      if (remainingQuota(user) >= need) {
        return { cents: 0, method: 'SUBSCRIPTION_QUOTA', quotaDays: need, baseCents, discountLabel: 'Inclus (quota)' };
      }
    }
    return { cents: baseCents, method: 'STRIPE_ONE_OFF', quotaDays: 0, baseCents, discountLabel: null };
  }

  // Bureau privé : réservation ponctuelle demi-journée / journée UNIQUEMENT, au
  // tarif saisi dans l'admin (colonnes de l'espace). Jamais inclus dans un
  // abonnement, ne consomme aucun quota, quel que soit le tier : règle métier.
  // Prix absent ou nul → indisponible (jamais une réservation à 0 € par erreur).
  if (cat === 'PRIVATE_OFFICE') {
    // Ceinture : un bureau privé se réserve en entier au forfait saisi. S'il n'est
    // pas exclusif (donnée aberrante), il serait traité comme un inventaire de
    // places : N réservations simultanées et tarif multiplié. On refuse de le tarifer.
    if (!space.exclusive) throw fail('ESPACE_NON_RESERVABLE');
    if (tarifType !== 'demi_journee' && tarifType !== 'journee') throw fail('TARIF_INDISPONIBLE');
    const col = tarifType === 'demi_journee' ? space.price_half_day_cents : space.price_day_cents;
    const unit = Number(col);
    if (!Number.isFinite(unit) || unit <= 0) throw fail('TARIF_INDISPONIBLE');
    const baseCents = Math.round(unit) * units;
    return { cents: baseCents, method: 'STRIPE_ONE_OFF', quotaDays: 0, baseCents, discountLabel: null };
  }

  // Garde-fou : une catégorie inconnue/absente (ex. CONFIDENTIAL, ou espace sans
  // catégorie marqué réservable en ligne) n'a aucune grille : on refuse plutôt
  // que de retomber sur un tarif qui ne le concerne pas.
  if (cat !== 'MEETING_ROOM') throw fail('TARIF_INDISPONIBLE');

  // MEETING_ROOM
  let base;
  if (tarifType === 'heure') base = config.pricing.MEETING_ROOM.heure * billedHours(startIso, endIso);
  else base = config.pricing.MEETING_ROOM[tarifType];
  if (base == null) throw fail('TARIF_INDISPONIBLE');
  const baseCents = base * units;

  if (tier === 'PREMIUM') {
    return { cents: 0, method: 'SUBSCRIPTION_UNLIMITED', quotaDays: 0, baseCents, discountLabel: 'Inclus' };
  }
  if (tier === 'CONFORT') {
    const cents = Math.round(baseCents * config.pricing.CONFORT_MEETING_DISCOUNT);
    return { cents, method: 'STRIPE_ONE_OFF', quotaDays: 0, baseCents, discountLabel: '−50 % Confort' };
  }
  return { cents: baseCents, method: 'STRIPE_ONE_OFF', quotaDays: 0, baseCents, discountLabel: null };
}

// ── Helpers de résolution unifiée (tarification + code promo) ─────────────────
const spaceByIdStmt = db.prepare(`SELECT * FROM spaces WHERE id = ? AND active = 1`);

const SPACE_TYPE_TO_CATEGORY = {
  open_space: 'OPEN_SPACE',
  meeting_room: 'MEETING_ROOM',
  private_office: 'PRIVATE_OFFICE',
  OPEN_SPACE: 'OPEN_SPACE',
  MEETING_ROOM: 'MEETING_ROOM',
  PRIVATE_OFFICE: 'PRIVATE_OFFICE',
  CONFIDENTIAL: 'CONFIDENTIAL',
};

const DURATION_TO_TARIF = {
  heure: 'heure',
  hour: 'heure',
  demi_journee: 'demi_journee',
  half_day: 'demi_journee',
  journee: 'journee',
  full_day: 'journee',
};

function toSpaceCategory(raw) {
  if (!raw) return null;
  const key = String(raw).trim();
  return SPACE_TYPE_TO_CATEGORY[key] || SPACE_TYPE_TO_CATEGORY[key.toLowerCase()] || SPACE_TYPE_TO_CATEGORY[key.toUpperCase()] || null;
}

function toTarifType(raw) {
  if (raw == null || raw === '') return null;
  return DURATION_TO_TARIF[String(raw).trim().toLowerCase()] || null;
}

function resolveSpaceInput(space, spaceId, spaceType) {
  let resolved = null;
  if (space && typeof space === 'object') {
    resolved = space;
  } else if (space != null && Number.isInteger(Number(space)) && Number(space) > 0) {
    resolved = spaceByIdStmt.get(Number(space)) || null;
  } else if (spaceId != null && Number.isInteger(Number(spaceId)) && Number(spaceId) > 0) {
    resolved = spaceByIdStmt.get(Number(spaceId)) || null;
  }
  const catFromType = toSpaceCategory(spaceType);
  if (resolved) {
    return resolved.category ? resolved : { ...resolved, category: catFromType };
  }
  if (catFromType) {
    return {
      id: 0,
      category: catFromType,
      online_bookable: catFromType === 'OPEN_SPACE' || catFromType === 'MEETING_ROOM' ? 1 : 0,
      exclusive: catFromType === 'MEETING_ROOM' || catFromType === 'PRIVATE_OFFICE' ? 1 : 0,
      capacity: 1,
    };
  }
  return null;
}

function buildSubscriptionRule(sub, user, subscriberDiscount) {
  if (sub.method === 'SUBSCRIPTION_UNLIMITED') {
    return {
      type: 'subscription',
      tier: user?.subscription_tier || null,
      label: sub.discountLabel || 'Inclus',
      discount: subscriberDiscount,
    };
  }
  if (sub.method === 'SUBSCRIPTION_QUOTA') {
    return {
      type: 'subscription_quota',
      tier: user?.subscription_tier || null,
      label: sub.discountLabel || 'Inclus (quota)',
      quotaDays: sub.quotaDays,
      discount: subscriberDiscount,
    };
  }
  if (subscriberDiscount > 0) {
    return {
      type: 'subscription_discount',
      tier: user?.subscription_tier || null,
      label: sub.discountLabel || 'Remise abonné',
      discount: subscriberDiscount,
    };
  }
  return null;
}

/**
 * Calcule le prix détaillé d'une réservation en appliquant séquentiellement :
 *   1. Tarif de base + avantages abonné (`effectivePricing`),
 *   2. Validation et application du code promo interne (si `promoCode` fourni et
 *      qu'il reste un montant > 0 après avantage abonné).
 *
 * @param {object} p
 * @param {number|null} [p.userId] Identifiant du membre.
 * @param {object|number|null} [p.space] Espace (objet ou id).
 * @param {string|null} [p.spaceType] Catégorie/type d'espace si `space` partiel.
 * @param {string|null} [p.duration] Durée (`heure`/`hour`, `demi_journee`/`half_day`, `journee`/`full_day`).
 * @param {string} p.startIso Début (ISO/UTC).
 * @param {string} p.endIso Fin (ISO/UTC).
 * @param {number} [p.seats] Places demandées (inventaire).
 * @param {string|null} [p.promoCode] Code promo interne éventuel.
 * @returns {{basePrice:number, subscriberDiscount:number, promoDiscount:number, finalAmount:number, appliedRules:object[], method:string, quotaDays:number, promo:object|null}}
 */
export function calculateBookingPrice({
  userId = null,
  space = null,
  spaceType = null,
  duration = null,
  startIso,
  endIso,
  seats = 1,
  promoCode = null,
}) {
  const resolvedSpace = resolveSpaceInput(space, space?.id, spaceType);
  if (!resolvedSpace) throw fail('ESPACE_INTROUVABLE');

  if (duration != null && duration !== '' && !toTarifType(duration)) {
    throw fail('TARIF_INDISPONIBLE');
  }
  const tarifType = toTarifType(duration) || 'heure';
  const user = userId ? loadPricingUser(userId) : null;

  const sub = effectivePricing({
    user,
    space: resolvedSpace,
    startIso,
    endIso,
    seats,
    tarifType,
  });

  const basePrice = sub.baseCents;
  const afterSubCents = sub.cents;
  const subscriberDiscount = Math.max(0, basePrice - afterSubCents);

  const appliedRules = [];
  const subRule = buildSubscriptionRule(sub, user, subscriberDiscount);
  if (subRule) appliedRules.push(subRule);

  let promo = null;
  let promoDiscount = 0;
  const cleanCode = promoCode != null ? String(promoCode).trim() : '';
  if (cleanCode && afterSubCents > 0) {
    const promoItem = {
      space_category: resolvedSpace.category,
      tarif_type: tarifType,
      price_cents: afterSubCents,
      base_cents: basePrice,
      subscriber_discount_cents: subscriberDiscount,
      hasSubscriberDiscount: subscriberDiscount > 0,
    };
    promo = validatePromoForItems({ code: cleanCode, userId, items: [promoItem] });
    promoDiscount = computeDiscountForItems(promo, [promoItem]).totalDiscount;
    appliedRules.push({
      type: 'promo',
      code: promo.code,
      discountType: promo.discount_type,
      discountValue: promo.discount_value,
      discount: promoDiscount,
    });
  }

  return {
    basePrice,
    subscriberDiscount,
    promoDiscount,
    finalAmount: Math.max(0, afterSubCents - promoDiscount),
    appliedRules,
    method: sub.method,
    quotaDays: sub.quotaDays,
    promo,
  };
}

/**
 * Calcule le détail tarifaire d'un panier multi-lignes (base + avantages
 * abonné séquentiels sur le quota + code promo interne).
 *
 * Accepte aussi bien des créneaux bruts (`space`/`space_id`, `duration`/`tarif_type`,
 * `startIso`/`start_at`, `endIso`/`end_at`, `seats`) que des lignes déjà tarifées
 * (ex. `reservation_holds` portant `cost`/`price_cents` et `payment_method`).
 *
 * @param {object} p
 * @param {number|null} [p.userId] Identifiant du membre.
 * @param {Array<object>} [p.items] Lignes du panier.
 * @param {string|null} [p.promoCode] Code promo interne éventuel.
 * @returns {{basePrice:number, subscriberDiscount:number, promoDiscount:number, finalAmount:number, appliedRules:object[], promo:object|null, items:object[]}}
 */
export function calculateCartPricing({ userId = null, items = [], promoCode = null }) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    return {
      basePrice: 0,
      subscriberDiscount: 0,
      promoDiscount: 0,
      finalAmount: 0,
      appliedRules: [],
      promo: null,
      items: [],
    };
  }

  const baseUser = userId ? loadPricingUser(userId) : null;
  let workingUser = baseUser ? { ...baseUser } : null;
  const appliedRules = [];
  const lineEntries = [];

  for (const it of list) {
    const rawDuration = it.tarif_type ?? it.tarifType ?? it.duration ?? null;
    if (rawDuration != null && rawDuration !== '' && !toTarifType(rawDuration)) {
      throw fail('TARIF_INDISPONIBLE');
    }
    const tarifType = toTarifType(rawDuration) || 'heure';
    const rawSpaceType = it.space_category ?? it.spaceCategory ?? it.spaceType ?? it.space_type ?? it.category ?? null;
    const resolvedSpace = resolveSpaceInput(it.space, it.space_id ?? it.spaceId, rawSpaceType);
    const startIso = it.startIso ?? it.start_at ?? null;
    const endIso = it.endIso ?? it.end_at ?? null;
    const seats = it.seats ?? 1;

    const hasExplicitPrice = it.price_cents != null || it.priceCents != null || it.cost != null;
    const isPrecomputed = hasExplicitPrice && (
      it.payment_method != null
      || it.method != null
      || it.base_cents != null
      || it.baseCents != null
      || it.subscriber_discount_cents != null
      || it.subscriberDiscountCents != null
      || !startIso
      || !endIso
    );

    let basePrice;
    let afterSubCents;
    let subscriberDiscount;
    let hasSubscriberDiscount;
    let method;
    let quotaDays;
    let discountLabel = it.discountLabel ?? null;

    if (isPrecomputed) {
      afterSubCents = Math.max(0, Math.round(Number(it.price_cents ?? it.priceCents ?? it.cost ?? 0) || 0));
      const explicitSubDisc = it.subscriber_discount_cents ?? it.subscriberDiscountCents;
      if (it.base_cents != null || it.baseCents != null) {
        basePrice = Math.max(0, Math.round(Number(it.base_cents ?? it.baseCents) || 0));
      } else if (explicitSubDisc != null) {
        basePrice = afterSubCents + Math.max(0, Math.round(Number(explicitSubDisc) || 0));
      } else if (it.payment_method !== 'FREE_ADMIN' && resolvedSpace && startIso && endIso) {
        try {
          basePrice = effectivePricing({
            user: null, space: resolvedSpace, startIso, endIso, seats, tarifType,
          }).baseCents;
        } catch {
          basePrice = afterSubCents;
        }
      } else {
        basePrice = afterSubCents;
      }
      subscriberDiscount = explicitSubDisc != null
        ? Math.max(0, Math.round(Number(explicitSubDisc) || 0))
        : Math.max(0, basePrice - afterSubCents);
      hasSubscriberDiscount = Boolean(
        it.hasSubscriberDiscount || it.has_subscriber_discount || subscriberDiscount > 0,
      );
      method = it.payment_method ?? it.method ?? (afterSubCents === 0 && hasSubscriberDiscount ? 'SUBSCRIPTION_UNLIMITED' : 'STRIPE_ONE_OFF');
      quotaDays = Number(it.quota_days ?? it.quotaDays ?? 0) || 0;
    } else {
      if (!resolvedSpace) throw fail('ESPACE_INTROUVABLE');
      const sub = effectivePricing({
        user: workingUser,
        space: resolvedSpace,
        startIso,
        endIso,
        seats,
        tarifType,
      });
      basePrice = sub.baseCents;
      afterSubCents = sub.cents;
      subscriberDiscount = Math.max(0, basePrice - afterSubCents);
      hasSubscriberDiscount = subscriberDiscount > 0;
      method = sub.method;
      quotaDays = sub.quotaDays;
      discountLabel = sub.discountLabel;
      if (workingUser && sub.method === 'SUBSCRIPTION_QUOTA' && sub.quotaDays > 0) {
        workingUser = {
          ...workingUser,
          open_space_quota_used: (Number(workingUser.open_space_quota_used) || 0) + sub.quotaDays,
        };
      }
    }

    const spaceCategoryVal = resolvedSpace?.category || toSpaceCategory(rawSpaceType);
    const spaceTypeNormalized = normalizeSpaceType(spaceCategoryVal || rawSpaceType);
    const durationNormalized = normalizeDuration(tarifType);

    if (method === 'SUBSCRIPTION_UNLIMITED' || method === 'SUBSCRIPTION_QUOTA' || subscriberDiscount > 0) {
      const rule = buildSubscriptionRule(
        { method, quotaDays, discountLabel },
        baseUser,
        subscriberDiscount,
      );
      if (rule) appliedRules.push(rule);
    }

    lineEntries.push({
      orig: it,
      spaceCategory: spaceCategoryVal,
      spaceType: spaceTypeNormalized,
      tarifType,
      duration: durationNormalized,
      basePrice,
      afterSubCents,
      subscriberDiscount,
      hasSubscriberDiscount,
      method,
      quotaDays,
    });
  }

  const totalBasePrice = lineEntries.reduce((s, e) => s + e.basePrice, 0);
  const totalSubscriberDiscount = lineEntries.reduce((s, e) => s + e.subscriberDiscount, 0);
  const subtotalAfterSub = lineEntries.reduce((s, e) => s + e.afterSubCents, 0);

  let promo = null;
  let promoDiscount = 0;
  let perItemDiscounts = lineEntries.map(() => 0);

  const cleanCode = promoCode != null ? String(promoCode).trim() : '';
  if (cleanCode && subtotalAfterSub > 0) {
    const promoItems = lineEntries.map((e) => ({
      space_category: e.spaceCategory,
      spaceType: e.spaceType,
      tarif_type: e.tarifType,
      duration: e.duration,
      price_cents: e.afterSubCents,
      base_cents: e.basePrice,
      subscriber_discount_cents: e.subscriberDiscount,
      hasSubscriberDiscount: e.hasSubscriberDiscount,
    }));
    promo = validatePromoForItems({ code: cleanCode, userId, items: promoItems });
    const computed = computeDiscountForItems(promo, promoItems);
    promoDiscount = computed.totalDiscount;
    perItemDiscounts = computed.perItemDiscounts;
    appliedRules.push({
      type: 'promo',
      code: promo.code,
      discountType: promo.discount_type,
      discountValue: promo.discount_value,
      discount: promoDiscount,
    });
  }

  const detailedItems = lineEntries.map((e, i) => {
    const itemPromoDisc = perItemDiscounts[i] || 0;
    return {
      ...e.orig,
      space_category: e.spaceCategory,
      spaceType: e.spaceType,
      tarif_type: e.tarifType,
      duration: e.duration,
      basePrice: e.basePrice,
      subscriberDiscount: e.subscriberDiscount,
      promoDiscount: itemPromoDisc,
      finalAmount: Math.max(0, e.afterSubCents - itemPromoDisc),
      method: e.method,
      quotaDays: e.quotaDays,
    };
  });

  return {
    basePrice: totalBasePrice,
    subscriberDiscount: totalSubscriberDiscount,
    promoDiscount,
    finalAmount: Math.max(0, subtotalAfterSub - promoDiscount),
    appliedRules,
    promo,
    items: detailedItems,
  };
}
