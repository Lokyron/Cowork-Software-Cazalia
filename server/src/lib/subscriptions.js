// Abonnements mensuels récurrents (orchestration BDD + Stripe).
//
// Stripe reste la source de vérité de l'état de l'abonnement (statut, période,
// formule) ; cette couche met la base en phase à la souscription et à chaque
// événement de webhook. Le quota Open Space (Essentiel) est RÉINITIALISÉ à chaque
// renouvellement facturé (`invoice.paid`).

import { db } from '../db.js';
import { config } from '../config.js';
import { fail } from './errors.js';
import { getStripe } from './settings.js';
import { nowIso, parisLocalToUtcIso, toUtcIso } from './time.js';

// Chargement paresseux de stripe.js : les fonctions purement BDD (ex. expiration
// et rafraîchissement de quota appelés depuis pricing.js) restent ainsi
// utilisables même dans un contexte où le SDK Stripe n'est pas installé.
const loadStripeLib = () => import('./stripe.js');

export const SUB_TIERS = ['ESSENTIEL', 'CONFORT', 'PREMIUM'];
export const TIER_RANK = { NONE: 0, ESSENTIEL: 1, CONFORT: 2, PREMIUM: 3 };

const getUser = db.prepare(`SELECT * FROM users WHERE id = ?`);
const setCustomerId = db.prepare(`UPDATE users SET stripe_customer_id = ? WHERE id = ?`);
const getUserByCustomer = db.prepare(`SELECT * FROM users WHERE stripe_customer_id = ?`);
const getUserBySubscription = db.prepare(`SELECT * FROM users WHERE stripe_subscription_id = ?`);

const applyStmt = db.prepare(
  `UPDATE users SET
      stripe_customer_id = @customer, stripe_subscription_id = @subscription,
      subscription_tier = @tier, subscription_status = @status,
      subscription_source = 'stripe', subscription_admin_note = NULL,
      current_period_start = @start, current_period_end = @end,
      subscription_cancel_at_period_end = @cancelAtEnd
    WHERE id = @id`
);
const resetQuotaStmt = db.prepare(
  `UPDATE users SET open_space_quota_used = 0, current_period_start = @start, current_period_end = @end
    WHERE id = @id`
);
const clearSubStmt = db.prepare(
  `UPDATE users SET stripe_subscription_id = NULL, subscription_tier = 'NONE',
      subscription_status = 'canceled', subscription_source = 'none',
      subscription_admin_note = NULL, subscription_cancel_at_period_end = 0,
      subscription_pending_tier = NULL, subscription_pending_at = NULL WHERE id = @id`
);
const setPendingChangeStmt = db.prepare(
  `UPDATE users SET subscription_pending_tier = ?, subscription_pending_at = ? WHERE id = ?`
);
const clearPendingChangeStmt = db.prepare(
  `UPDATE users SET subscription_pending_tier = NULL, subscription_pending_at = NULL WHERE id = ?`
);
const setCancelFlagStmt = db.prepare(
  `UPDATE users SET subscription_cancel_at_period_end = ? WHERE id = ?`
);
const grantAdminSubStmt = db.prepare(
  `UPDATE users SET
      stripe_subscription_id = NULL,
      subscription_tier = @tier,
      subscription_status = 'active',
      subscription_source = 'admin',
      subscription_admin_note = @note,
      current_period_start = @start,
      current_period_end = @end,
      subscription_cancel_at_period_end = 0
    WHERE id = @id`
);
const expireAdminSubStmt = db.prepare(
  `UPDATE users SET
      subscription_tier = 'NONE',
      subscription_status = 'canceled',
      subscription_source = 'none',
      subscription_admin_note = NULL,
      current_period_end = NULL,
      subscription_cancel_at_period_end = 0
    WHERE id = ?`
);
const refreshAdminQuotaStmt = db.prepare(
  `UPDATE users SET open_space_quota_used = 0, current_period_start = ? WHERE id = ?`
);

function parseUtcTimestamp(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)
    ? `${s.replace(' ', 'T')}Z`
    : s;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function addMonthsClampedUtc(anchorDate, months) {
  const totalMonths = anchorDate.getUTCFullYear() * 12 + anchorDate.getUTCMonth() + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(anchorDate.getUTCDate(), maxDay);
  return new Date(Date.UTC(
    targetYear,
    targetMonth,
    targetDay,
    anchorDate.getUTCHours(),
    anchorDate.getUTCMinutes(),
    anchorDate.getUTCSeconds(),
    anchorDate.getUTCMilliseconds(),
  ));
}

function isAdminActive(user) {
  return user?.subscription_source === 'admin' && user?.subscription_status === 'active';
}

/**
 * Si l'utilisateur porte un abonnement offert par l'admin dont l'échéance est
 * dépassée, le fait expirer en base (passage en NONE / canceled) et renvoie
 * l'état à jour. Sans effet pour les abonnements Stripe ou sans échéance.
 */
export function expireAdminSubscriptionIfDue(user) {
  if (!user) return null;
  if (!isAdminActive(user)) return user;
  if (!user.current_period_end) return user;
  const endMs = Date.parse(user.current_period_end);
  if (!Number.isFinite(endMs) || endMs > Date.now()) return user;
  expireAdminSubStmt.run(user.id);
  return {
    ...user,
    subscription_tier: 'NONE',
    subscription_status: 'canceled',
    subscription_source: 'none',
    subscription_admin_note: null,
    current_period_end: null,
    subscription_cancel_at_period_end: 0,
  };
}

/**
 * Si l'utilisateur porte un abonnement offert par l'admin actif et non expiré,
 * vérifie si plus d'un mois s'est écoulé depuis `current_period_start` (ou
 * `created_at` si null). Si oui, avance `current_period_start` d'un mois
 * (jusqu'à la période courante) et remet `open_space_quota_used = 0` en base.
 */
export function refreshAdminMonthlyQuotaIfDue(user) {
  if (!user) return null;
  if (!isAdminActive(user)) return user;
  if (user.current_period_end) {
    const endMs = Date.parse(user.current_period_end);
    if (Number.isFinite(endMs) && endMs <= Date.now()) return user;
  }
  const anchor = parseUtcTimestamp(user.current_period_start || user.created_at);
  if (!anchor) return user;

  const now = new Date();
  const nowMs = now.getTime();
  if (nowMs <= anchor.getTime()) return user;

  const roughDiff = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12
    + (now.getUTCMonth() - anchor.getUTCMonth());
  let monthsElapsed = Math.max(0, roughDiff - 1);
  while (addMonthsClampedUtc(anchor, monthsElapsed + 1).getTime() <= nowMs) {
    monthsElapsed += 1;
  }
  if (monthsElapsed < 1) return user;

  const nextStartIso = addMonthsClampedUtc(anchor, monthsElapsed).toISOString();
  refreshAdminQuotaStmt.run(nextStartIso, user.id);
  return {
    ...user,
    current_period_start: nextStartIso,
    open_space_quota_used: 0,
  };
}

function hasActiveStripeSub(user) {
  return Boolean(
    user?.stripe_subscription_id
    && (user.subscription_status === 'active' || user.subscription_status === 'past_due')
  );
}

function hasActiveAdminSub(user) {
  return user?.subscription_source === 'admin'
    && user?.subscription_status === 'active'
    && (!user.current_period_end || Date.parse(user.current_period_end) > Date.now());
}

// ── Utilitaires de mapping Stripe ─────────────────────────────────────────────
/** Formule correspondant à un Price ID d'abonnement, ou null. */
export function tierForPriceId(priceId) {
  if (!priceId) return null;
  const prices = getStripe().subscriptionPrices || {};
  for (const tier of SUB_TIERS) if (prices[tier] && prices[tier] === priceId) return tier;
  return null;
}

// Statut applicatif à partir du statut Stripe.
function mapStatus(stripeStatus) {
  if (stripeStatus === 'active' || stripeStatus === 'trialing') return 'active';
  if (stripeStatus === 'past_due' || stripeStatus === 'unpaid') return 'past_due';
  return 'canceled';
}

// ISO/UTC depuis un timestamp Stripe (secondes). Lit la période au niveau de
// l'abonnement, avec repli sur le premier item (API récentes).
function periodFromSubscription(sub) {
  const item = sub?.items?.data?.[0];
  const start = sub?.current_period_start ?? item?.current_period_start ?? null;
  const end = sub?.current_period_end ?? item?.current_period_end ?? null;
  return {
    start: start ? new Date(start * 1000).toISOString() : null,
    end: end ? new Date(end * 1000).toISOString() : null,
  };
}
function priceIdOf(sub) { return sub?.items?.data?.[0]?.price?.id || null; }
// Résiliation programmée : vraie aussi quand Stripe pose une date `cancel_at`
// (résiliation planifiée depuis le portail de facturation).
function cancelAtEndOf(sub) { return (sub?.cancel_at_period_end || sub?.cancel_at) ? 1 : 0; }
export function tierOfSubscription(sub) {
  // Priorité au Price ID réel de l'abonnement (source de vérité lors d'un
  // changement de formule), repli sur les métadonnées posées à la souscription.
  const fromPrice = tierForPriceId(priceIdOf(sub));
  if (fromPrice) return fromPrice;
  const metaTier = sub?.metadata?.tier;
  if (SUB_TIERS.includes(metaTier)) return metaTier;
  return null;
}

// ── Souscription (parcours membre) ───────────────────────────────────────────
async function ensureCustomerId(user) {
  if (user.stripe_customer_id) return user.stripe_customer_id;
  const { createCustomer } = await loadStripeLib();
  const customer = await createCustomer({ email: user.email, name: user.display_name, userId: user.id });
  setCustomerId.run(customer.id, user.id);
  return customer.id;
}

/**
 * Démarre la souscription d'une formule : crée (ou réutilise) le client Stripe
 * puis une session Checkout `mode:subscription`. L'activation se fait au webhook.
 *
 * @param {number} userId Membre abonné.
 * @param {string} tier 'ESSENTIEL'|'CONFORT'|'PREMIUM'.
 * @param {string} baseUrl Origine publique.
 * @returns {Promise<{url:string}>}
 * @throws {Error} `TIER_INVALIDE`, `ABONNEMENT_INDISPONIBLE`, `DEJA_ABONNE`, `UTILISATEUR_INTROUVABLE`.
 */
export async function startSubscriptionCheckout(userId, tier, baseUrl) {
  if (!SUB_TIERS.includes(tier)) throw fail('TIER_INVALIDE');
  const cfg = getStripe();
  const priceId = cfg.subscriptionPrices?.[tier];
  if (!cfg.enabled || !priceId) throw fail('ABONNEMENT_INDISPONIBLE');
  const user = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  // Déjà abonné (actif Stripe ou offert par l'admin) : pas de second Checkout.
  if (hasActiveStripeSub(user) || hasActiveAdminSub(user)) {
    throw fail('DEJA_ABONNE');
  }
  const customerId = await ensureCustomerId(user);
  const { createSubscriptionCheckoutSession } = await loadStripeLib();
  const session = await createSubscriptionCheckoutSession({ customerId, priceId, userId, tier, baseUrl });
  return { url: session.url };
}

/**
 * Ouvre le Customer Portal Stripe pour l'abonné (gestion CB/factures/résiliation).
 * @param {number} userId
 * @param {string} baseUrl
 * @returns {Promise<{url:string}>}
 * @throws {Error} `AUCUN_ABONNEMENT`, `ABONNEMENT_INDISPONIBLE`.
 */
export async function startBillingPortal(userId, baseUrl) {
  const user = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (!getStripe().enabled) throw fail('ABONNEMENT_INDISPONIBLE');
  if (user.subscription_source === 'admin' || !user.stripe_customer_id) throw fail('AUCUN_ABONNEMENT');
  const { createBillingPortalSession } = await loadStripeLib();
  const session = await createBillingPortalSession({ customerId: user.stripe_customer_id, baseUrl });
  return { url: session.url };
}

/**
 * Résumé d'abonnement pour l'espace client (jauge de quota, statut, période, origine).
 * @param {number} userId
 * @returns {{tier:string, status:string, source:string, current_period_end:string|null, cancel_at_period_end:boolean, quota_used:number, quota_total:number}}
 */
export function getSubscriptionSummary(userId) {
  let u = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!u) throw fail('UTILISATEUR_INTROUVABLE');
  u = refreshAdminMonthlyQuotaIfDue(u);
  return {
    tier: u.subscription_tier || 'NONE',
    status: u.subscription_status || 'none',
    source: u.subscription_source || (u.stripe_subscription_id ? 'stripe' : 'none'),
    current_period_end: u.current_period_end || null,
    cancel_at_period_end: !!u.subscription_cancel_at_period_end,
    pending_tier: u.subscription_pending_tier || null,
    pending_at: u.subscription_pending_at || null,
    quota_used: Number(u.open_space_quota_used) || 0,
    quota_total: config.pricing.ESSENTIEL_QUOTA_DAYS,
  };
}

/**
 * Résilie l'abonnement du membre, ou revient sur une résiliation demandée.
 *
 * La résiliation prend effet AU TERME de la période déjà payée : l'accès et le
 * quota courent jusque-là, et aucun remboursement au prorata n'est effectué.
 * Stripe émettra `customer.subscription.deleted` le jour venu, ce qui repassera
 * le membre en NONE (cf. applySubscriptionDeleted).
 *
 * @param {number} userId
 * @param {boolean} cancel true = résilier au terme, false = reprendre.
 * @returns {Promise<{cancel_at_period_end:boolean, current_period_end:string|null}>}
 * @throws {Error} `AUCUN_ABONNEMENT`, `ABONNEMENT_INDISPONIBLE`, `UTILISATEUR_INTROUVABLE`.
 */
export async function setCancellation(userId, cancel) {
  const user = getUser.get(userId);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (!getStripe().enabled) throw fail('ABONNEMENT_INDISPONIBLE');
  // Un abonnement déjà résilié (statut canceled) n'a plus rien à programmer.
  if (!user.stripe_subscription_id || user.subscription_status === 'canceled') throw fail('AUCUN_ABONNEMENT');

  const { setSubscriptionCancelAtPeriodEnd } = await loadStripeLib();
  const sub = await setSubscriptionCancelAtPeriodEnd(user.stripe_subscription_id, cancel);
  // On n'attend pas le webhook pour rendre la main : l'espace client doit
  // refléter la demande immédiatement. Le webhook confirmera ensuite.
  const flag = cancelAtEndOf(sub);
  setCancelFlagStmt.run(flag, user.id);
  const { end } = periodFromSubscription(sub);
  return { cancel_at_period_end: !!flag, current_period_end: end || user.current_period_end || null };
}

function assertPlanChangeEligible(userId, targetTier) {
  const cleanTier = String(targetTier || '').toUpperCase();
  if (!SUB_TIERS.includes(cleanTier)) throw fail('TIER_INVALIDE');
  const user = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (user.subscription_source === 'admin') throw fail('ABONNEMENT_ADMIN');
  if (!user.stripe_subscription_id || user.subscription_status !== 'active') throw fail('AUCUN_ABONNEMENT');
  const currentTier = user.subscription_tier || 'NONE';
  if (currentTier === cleanTier) throw fail('MEME_FORMULE');
  const cfg = getStripe();
  const newPriceId = cfg.subscriptionPrices?.[cleanTier];
  if (!cfg.enabled || !newPriceId) throw fail('ABONNEMENT_INDISPONIBLE');
  return { user, currentTier, targetTier: cleanTier, newPriceId, cfg };
}

/**
 * Prévisualise un changement de formule (upgrade immédiat avec prorata ou
 * downgrade programmé à la prochaine facturation sans mouvement monétaire).
 *
 * @param {number} userId
 * @param {string} targetTier
 * @returns {Promise<{direction:string, current_tier:string, target_tier:string, immediate:boolean, amount_due_cents:number, currency:string, effective_at:string|null}>}
 */
export async function previewPlanChange(userId, targetTier) {
  const { user, currentTier, targetTier: cleanTier, newPriceId } = assertPlanChangeEligible(userId, targetTier);
  const isUpgrade = (TIER_RANK[cleanTier] ?? 0) > (TIER_RANK[currentTier] ?? 0);

  if (!isUpgrade) {
    return {
      direction: 'downgrade',
      current_tier: currentTier,
      target_tier: cleanTier,
      immediate: false,
      amount_due_cents: 0,
      currency: 'eur',
      effective_at: user.current_period_end || null,
    };
  }

  const { retrieveSubscription, previewSubscriptionUpgrade } = await loadStripeLib();
  const sub = await retrieveSubscription(user.stripe_subscription_id);
  const item = sub?.items?.data?.[0];
  if (!sub || !item?.id) throw fail('AUCUN_ABONNEMENT');

  const invoice = await previewSubscriptionUpgrade({
    customerId: user.stripe_customer_id || String(sub.customer),
    subscriptionId: sub.id,
    subscriptionItemId: item.id,
    newPriceId,
  });

  return {
    direction: 'upgrade',
    current_tier: currentTier,
    target_tier: cleanTier,
    immediate: true,
    amount_due_cents: Math.max(0, Number(invoice?.amount_due ?? invoice?.total ?? 0)),
    currency: invoice?.currency || 'eur',
    effective_at: nowIso(),
  };
}

/**
 * Exécute un changement de formule :
 * - Upgrade : immédiat avec facturation de la différence au prorata.
 * - Downgrade : programmé à la prochaine échéance via Subscription Schedule.
 *
 * @param {number} userId
 * @param {string} targetTier
 */
export async function changePlan(userId, targetTier) {
  const { user, currentTier, targetTier: cleanTier, newPriceId, cfg } = assertPlanChangeEligible(userId, targetTier);
  const isUpgrade = (TIER_RANK[cleanTier] ?? 0) > (TIER_RANK[currentTier] ?? 0);

  const {
    retrieveSubscription,
    updateSubscriptionTier,
    scheduleSubscriptionDowngrade,
    releaseSubscriptionSchedule,
  } = await loadStripeLib();
  const sub = await retrieveSubscription(user.stripe_subscription_id);
  const item = sub?.items?.data?.[0];
  if (!sub || !item?.id) throw fail('AUCUN_ABONNEMENT');

  if (isUpgrade) {
    const existingSchedId = typeof sub.schedule === 'string' ? sub.schedule : sub.schedule?.id;
    if (existingSchedId) {
      await releaseSubscriptionSchedule(existingSchedId);
    }
    const updatedSub = await updateSubscriptionTier({
      subscriptionId: sub.id,
      subscriptionItemId: item.id,
      newPriceId,
      newTier: cleanTier,
    });

    if (updatedSub?.pending_update) {
      return {
        direction: 'upgrade',
        status: 'pending_payment',
        tier: currentTier,
        target_tier: cleanTier,
        hosted_invoice_url: updatedSub.latest_invoice?.hosted_invoice_url || null,
      };
    }

    applySubscriptionUpdate(updatedSub);
    clearPendingChangeStmt.run(user.id);
    return {
      direction: 'upgrade',
      status: 'applied',
      tier: tierOfSubscription(updatedSub) || cleanTier,
      pending_tier: null,
      pending_at: null,
      current_period_end: periodFromSubscription(updatedSub).end || user.current_period_end || null,
    };
  }

  // Downgrade : programmé à la fin de la période en cours sans mouvement monétaire.
  const currentPriceId = item.price?.id || cfg.subscriptionPrices?.[currentTier];
  const currentPeriodStartUnix = sub.current_period_start ?? item.current_period_start;
  const currentPeriodEndUnix = sub.current_period_end ?? item.current_period_end;
  if (!currentPriceId || !currentPeriodStartUnix || !currentPeriodEndUnix) {
    throw fail('ABONNEMENT_INDISPONIBLE');
  }

  await scheduleSubscriptionDowngrade({
    subscriptionId: sub.id,
    scheduleId: sub.schedule,
    currentPriceId,
    currentPeriodStartUnix,
    currentPeriodEndUnix,
    newPriceId,
    newTier: cleanTier,
  });

  const pendingAtIso = new Date(currentPeriodEndUnix * 1000).toISOString();
  setPendingChangeStmt.run(cleanTier, pendingAtIso, user.id);

  return {
    direction: 'downgrade',
    status: 'scheduled',
    tier: currentTier,
    pending_tier: cleanTier,
    pending_at: pendingAtIso,
    current_period_end: pendingAtIso,
  };
}

/**
 * Annule un downgrade programmé (libère le Subscription Schedule Stripe et
 * efface `subscription_pending_tier` / `subscription_pending_at`).
 *
 * @param {number} userId
 */
export async function cancelPendingDowngrade(userId) {
  const user = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (user.subscription_source === 'admin') throw fail('ABONNEMENT_ADMIN');
  if (!user.stripe_subscription_id || user.subscription_status !== 'active') throw fail('AUCUN_ABONNEMENT');
  if (!user.subscription_pending_tier) throw fail('AUCUN_CHANGEMENT_PROGRAMME');
  if (!getStripe().enabled) throw fail('ABONNEMENT_INDISPONIBLE');

  const { retrieveSubscription, releaseSubscriptionSchedule } = await loadStripeLib();
  const sub = await retrieveSubscription(user.stripe_subscription_id);
  const schedId = typeof sub?.schedule === 'string' ? sub.schedule : sub?.schedule?.id;
  if (schedId) {
    await releaseSubscriptionSchedule(schedId);
  }
  clearPendingChangeStmt.run(user.id);

  return {
    ok: true,
    tier: user.subscription_tier,
    pending_tier: null,
    pending_at: null,
  };
}

// ── Écritures déclenchées par le webhook ─────────────────────────────────────
function resolveUserForSub(sub) {
  const metaUserId = Number(sub?.metadata?.user_id);
  if (metaUserId) return getUser.get(metaUserId) || null;
  if (sub?.customer) return getUserByCustomer.get(String(sub.customer)) || null;
  return null;
}

/**
 * Active (ou réactive) l'abonnement d'un membre à partir d'un abonnement Stripe.
 * Remise à zéro du quota : une nouvelle souscription repart de 12 jours.
 */
export function applySubscriptionActive(sub) {
  const user = resolveUserForSub(sub);
  if (!user) return { matched: false };
  if (isAdminActive(user)) return { matched: false, skippedAdmin: true };
  const { start, end } = periodFromSubscription(sub);
  const tier = tierOfSubscription(sub) || 'NONE';
  const status = mapStatus(sub.status);
  const tx = db.transaction(() => {
    applyStmt.run({
      id: user.id, customer: String(sub.customer) || user.stripe_customer_id,
      subscription: sub.id, tier, status, start, end, cancelAtEnd: cancelAtEndOf(sub),
    });
    // Quota remis à zéro UNIQUEMENT à l'entrée dans une nouvelle souscription.
    // Cette fonction est rejouée (webhook + confirmation au retour du Checkout,
    // rechargement de page) : sans cette garde, un rejeu pour la même
    // souscription effacerait le quota déjà consommé. Les renouvellements
    // passent par `applyInvoicePaid`, qui gère son propre reset.
    if (user.stripe_subscription_id !== sub.id) {
      db.prepare(`UPDATE users SET open_space_quota_used = 0 WHERE id = ?`).run(user.id);
    }
  });
  tx();
  return { matched: true, userId: user.id, tier, status };
}

/** Met l'abonnement à jour (upgrade/downgrade, past_due) sans toucher au quota. */
export function applySubscriptionUpdate(sub) {
  const user = resolveUserForSub(sub) || getUserBySubscription.get(sub.id);
  if (!user) return { matched: false };
  if (isAdminActive(user)) return { matched: false, skippedAdmin: true };
  const { start, end } = periodFromSubscription(sub);
  const tier = tierOfSubscription(sub) || user.subscription_tier || 'NONE';
  const status = mapStatus(sub.status);
  const tx = db.transaction(() => {
    applyStmt.run({
      id: user.id, customer: String(sub.customer) || user.stripe_customer_id,
      subscription: sub.id, tier, status, start, end, cancelAtEnd: cancelAtEndOf(sub),
    });
    if (user.subscription_pending_tier && user.subscription_pending_tier === tier) {
      clearPendingChangeStmt.run(user.id);
    }
  });
  tx();
  return { matched: true, userId: user.id, tier, status };
}

/** Renouvellement facturé : réinitialise le quota + met à jour la période. */
export function applyInvoicePaid(invoice) {
  const subId = typeof invoice?.subscription === 'string' ? invoice.subscription
    : invoice?.subscription?.id || invoice?.parent?.subscription_details?.subscription || null;
  let user = subId ? getUserBySubscription.get(subId) : null;
  if (!user && invoice?.customer) user = getUserByCustomer.get(String(invoice.customer));
  if (!user) return { matched: false };
  if (isAdminActive(user)) return { matched: false, skippedAdmin: true };
  // Période depuis les lignes de facture (abonnement). Repli : conserve l'existant.
  const line = invoice?.lines?.data?.[0];
  const start = line?.period?.start ? new Date(line.period.start * 1000).toISOString() : user.current_period_start;
  const end = line?.period?.end ? new Date(line.period.end * 1000).toISOString() : user.current_period_end;
  resetQuotaStmt.run({ id: user.id, start, end });
  return { matched: true, userId: user.id };
}

/** Fin d'abonnement : repasse le membre en NONE. */
export function applySubscriptionDeleted(sub) {
  const user = resolveUserForSub(sub) || getUserBySubscription.get(sub.id);
  if (!user) return { matched: false };
  if (isAdminActive(user)) return { matched: false, skippedAdmin: true };
  clearSubStmt.run({ id: user.id });
  return { matched: true, userId: user.id };
}

/**
 * Active l'abonnement à partir d'une session Checkout complétée (mode subscription).
 * Lit l'abonnement réel chez Stripe pour disposer du statut/période/prix exacts.
 */
export async function activateFromCheckoutSession(session) {
  const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
  if (!subId) return { matched: false };
  const { retrieveSubscription } = await loadStripeLib();
  const sub = await retrieveSubscription(subId);
  if (!sub) return { matched: false };
  // Propage le contexte de la session si l'abonnement n'a pas de métadonnées.
  if (!sub.metadata) sub.metadata = {};
  if (!sub.metadata.user_id && session.metadata?.user_id) sub.metadata.user_id = session.metadata.user_id;
  if (!sub.metadata.tier && session.metadata?.tier) sub.metadata.tier = session.metadata.tier;
  if (!sub.customer && session.customer) sub.customer = session.customer;
  return applySubscriptionActive(sub);
}

/**
 * Confirme au retour du Checkout (sans attendre le webhook) qu'une session
 * d'abonnement est payée, puis active l'abonnement. Vérification côté serveur :
 * la session est relue chez Stripe et doit appartenir à l'appelant.
 *
 * @param {number|string} userId Utilisateur authentifié.
 * @param {string} sessionId Identifiant de session Checkout (`cs_...`).
 * @returns {Promise<{status:'not_found'|'invalid'|'pending'}|{status:'activated', subscription:object}>}
 * @throws {Error} `SESSION_AUTRE_UTILISATEUR`, `STRIPE_NON_CONFIGURE`.
 */
export async function confirmSubscriptionCheckout(userId, sessionId) {
  if (!getStripe().enabled) throw fail('STRIPE_NON_CONFIGURE');
  const { retrieveCheckoutSession } = await loadStripeLib();
  const session = await retrieveCheckoutSession(sessionId);
  if (!session) return { status: 'not_found' };
  if (session.mode !== 'subscription') return { status: 'invalid' };
  // Contrôle de propriété : on n'active jamais l'abonnement d'un autre membre.
  const me = String(userId);
  if (String(session.client_reference_id) !== me && String(session.metadata?.user_id) !== me) {
    throw fail('SESSION_AUTRE_UTILISATEUR');
  }
  // Paiement asynchrone non encore abouti : on laisse le webhook trancher.
  if (session.payment_status !== 'paid') return { status: 'pending' };
  await activateFromCheckoutSession(session);
  return { status: 'activated', subscription: getSubscriptionSummary(userId) };
}

// ── Attribution / retrait manuel par l'admin (abonnement offert) ──────────────
function parseAdminExpiration(expiresAt) {
  if (expiresAt === null || expiresAt === undefined) return null;
  const raw = String(expiresAt).trim();
  if (!raw) return null;
  let iso;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) {
    const [, y, mo, d] = m;
    const year = Number(y);
    const month = Number(mo);
    const day = Number(d);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
      throw fail('DATE_INVALIDE');
    }
    // Fin de la journée choisie en heure de Paris (minuit suivant).
    iso = parisLocalToUtcIso(year, month, day, 1440);
  } else {
    iso = toUtcIso(raw);
  }
  if (Date.parse(iso) <= Date.now()) throw fail('DATE_EXPIRATION_PASSEE');
  return iso;
}

/**
 * Attribue ou met à jour un abonnement offert par l'administrateur sur un compte.
 * Refuse si le membre possède déjà un abonnement Stripe actif/past_due afin de ne
 * pas écraser une facturation en cours.
 *
 * @param {number} userId
 * @param {{tier: string, expires_at?: string|null, note?: string|null}} opts
 */
export function adminGrantSubscription(userId, { tier, expires_at = null, note = null } = {}) {
  const cleanTier = String(tier || '').toUpperCase();
  if (!SUB_TIERS.includes(cleanTier)) throw fail('TIER_INVALIDE');

  const user = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (hasActiveStripeSub(user)) throw fail('ABONNEMENT_STRIPE_ACTIF');

  const endIso = parseAdminExpiration(expires_at);
  const cleanNote = note != null && String(note).trim() ? String(note).trim().slice(0, 200) : null;
  const startIso = nowIso();
  const shouldResetQuota = user.subscription_source !== 'admin'
    || user.subscription_status !== 'active'
    || user.subscription_tier !== cleanTier;

  const tx = db.transaction(() => {
    grantAdminSubStmt.run({
      id: user.id,
      tier: cleanTier,
      note: cleanNote,
      start: startIso,
      end: endIso,
    });
    if (shouldResetQuota) {
      db.prepare(`UPDATE users SET open_space_quota_used = 0 WHERE id = ?`).run(user.id);
    }
  });
  tx();

  return {
    tier: cleanTier,
    status: 'active',
    source: 'admin',
    current_period_end: endIso,
    note: cleanNote,
  };
}

/**
 * Retire un abonnement offert par l'administrateur.
 * Refuse si le membre n'a pas d'abonnement offert actif (ou s'il a un abonnement Stripe).
 */
export function adminRevokeSubscription(userId) {
  const user = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (hasActiveStripeSub(user)) throw fail('ABONNEMENT_STRIPE_ACTIF');
  if (user.subscription_source !== 'admin' || user.subscription_status !== 'active') {
    throw fail('AUCUN_ABONNEMENT');
  }
  expireAdminSubStmt.run(user.id);
  return { ok: true };
}

/**
 * Liste les factures d'abonnement Stripe du membre connecté.
 * Retourne une liste vide si le membre n'a pas encore de profil client Stripe.
 */
export async function getSubscriptionInvoices(userId) {
  const user = getUser.get(userId);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (!user.stripe_customer_id || !getStripe().enabled) return { invoices: [] };
  const { listCustomerInvoices } = await loadStripeLib();
  const invoices = await listCustomerInvoices(user.stripe_customer_id);
  return { invoices };
}

/**
 * Retourne la carte enregistrée par défaut chez Stripe pour le membre connecté,
 * ainsi que la clé publique Stripe nécessaire à Stripe Elements.
 */
export async function getSubscriptionPaymentMethod(userId) {
  const user = getUser.get(userId);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  const cfg = getStripe();
  if (!cfg.enabled || !user.stripe_customer_id) {
    return { payment_method: null, publishable_key: cfg.publishableKey || null };
  }
  const { getCustomerDefaultPaymentMethod } = await loadStripeLib();
  const payment_method = await getCustomerDefaultPaymentMethod(user.stripe_customer_id, user.stripe_subscription_id);
  return { payment_method, publishable_key: cfg.publishableKey || null };
}

/**
 * Crée un SetupIntent Stripe pour mettre à jour la carte bancaire en interne
 * via Stripe Elements (aucune redirection hors du site).
 */
export async function createSubscriptionSetupIntent(userId) {
  const user = expireAdminSubscriptionIfDue(getUser.get(userId));
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  const cfg = getStripe();
  if (!cfg.enabled) throw fail('ABONNEMENT_INDISPONIBLE');
  if (!cfg.publishableKey) throw fail('STRIPE_CLE_PUBLIQUE_MANQUANTE');
  const customerId = await ensureCustomerId(user);
  const { createCustomerSetupIntent } = await loadStripeLib();
  const si = await createCustomerSetupIntent(customerId);
  return { client_secret: si.client_secret, publishable_key: cfg.publishableKey };
}

/**
 * Enregistre la nouvelle carte validée via SetupIntent comme moyen de paiement
 * par défaut du client et de son abonnement Stripe actif.
 */
export async function saveSubscriptionPaymentMethod(userId, paymentMethodId) {
  const user = getUser.get(userId);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (!getStripe().enabled) throw fail('ABONNEMENT_INDISPONIBLE');
  if (!user.stripe_customer_id) throw fail('AUCUN_ABONNEMENT');
  if (typeof paymentMethodId !== 'string' || !paymentMethodId.trim().startsWith('pm_')) {
    throw fail('METHODE_PAIEMENT_INVALIDE');
  }
  const { setCustomerDefaultPaymentMethod } = await loadStripeLib();
  const payment_method = await setCustomerDefaultPaymentMethod(
    user.stripe_customer_id,
    paymentMethodId.trim(),
    user.stripe_subscription_id,
  );
  return { payment_method };
}
