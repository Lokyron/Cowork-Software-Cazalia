// Intégration Stripe - paiement des réservations et abonnements par Checkout hébergé.
//
// Choix d'architecture :
//   - Checkout HÉBERGÉ : la page de paiement est servie par Stripe, aucune donnée
//     de carte ne transite par nos serveurs (conforme aux CGV/CGU).
//   - Le crédit du portefeuille est déclenché par le WEBHOOK `checkout.session.
//     completed`, jamais par la redirection de retour : seul le webhook (signé)
//     fait foi (le client peut fermer l'onglet avant la redirection).
//   - Clés lues à CHAUD depuis les réglages : une rotation de clé en base prend
//     effet sans redémarrage.

import Stripe from 'stripe';
import { config } from '../config.js';
import { getStripe } from './settings.js';

/**
 * Résout l'URL de base utilisée par Stripe pour `success_url` / `cancel_url`.
 *
 * Quand `config.publicBaseUrl` est défini (ex. `https://cazalia.fr`), un client
 * accédant au site via l'alias `www.` (ou inversement à l'apex) possède un
 * cookie de session lié à ce `Host` exact. Si le `Host` entrant correspond au
 * même domaine racine (`www.` vs apex) et au même port, on conserve l'origine
 * demandée afin que le cookie reste valide au retour de Stripe. Tout autre
 * `Host` est ignoré pour prévenir l'injection d'en-tête `Host`.
 *
 * @param {import('express').Request} req Requête Express entrante.
 * @returns {string} Origine sans slash final.
 */
export function resolveCheckoutBaseUrl(req) {
  const fallbackReqOrigin = () => `${req.protocol}://${req.get('host')}`;
  if (!config.publicBaseUrl) return fallbackReqOrigin();

  let configured;
  try {
    configured = new URL(config.publicBaseUrl);
  } catch {
    return fallbackReqOrigin();
  }

  const rawHost = String(req.get('host') || '').trim();
  if (!rawHost || /[\s@/\\?#]/.test(rawHost)) return configured.origin;

  let incoming;
  try {
    incoming = new URL(`${configured.protocol}//${rawHost}`);
  } catch {
    return configured.origin;
  }

  if (incoming.username || incoming.password || incoming.pathname !== '/' || incoming.search || incoming.hash) {
    return configured.origin;
  }

  const apex = configured.hostname.replace(/^www\./, '');
  const sameRoot = incoming.hostname === apex || incoming.hostname === `www.${apex}`;
  if (!sameRoot || incoming.port !== configured.port) {
    return configured.origin;
  }

  return incoming.origin;
}

/**
 * Client Stripe construit avec la clé secrète courante, ou `null` si absente.
 * @returns {Stripe|null}
 */
function client() {
  const { secretKey } = getStripe();
  if (!secretKey) return null;
  return new Stripe(secretKey);
}

// Fabrique de client Stripe partagée (clé lue à chaud).
export { client as getClient };

/**
 * Crée une session Checkout pour PAYER une réservation (ou un panier de créneaux).
 * Une ligne par créneau ; le crédit du portefeuille n'existe plus - on paie le
 * montant réel en euros. La réservation est créée au webhook (cf. lib/orders.js).
 *
 * @param {object} params
 * @param {number} params.userId Membre qui réserve.
 * @param {Array<{price_cents:number,final_cents?:number,label?:string}>} params.items Lignes à facturer.
 * @param {string} params.baseUrl Origine publique (URL de retour).
 * @param {{id:number}|null} [params.promo] Code promo interne déjà validé et ventilé.
 * @param {number} [params.discountCents] Remise promo totale appliquée (en centimes).
 * @returns {Promise<import('stripe').Stripe.Checkout.Session>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function createBookingCheckoutSession({ userId, items, baseUrl, promo = null, discountCents = 0 }) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  const base = String(baseUrl || '').replace(/\/$/, '');
  // Les lignes à 0 € (couvertes par l'abonnement ou entièrement remisées par
  // un code promo ciblé) sont exclues de la session Stripe (Checkout refuse un
  // montant nul). Elles restent dans le payload de la commande et deviennent des
  // réservations au webhook.
  const line_items = items
    .filter((it) => (it.final_cents ?? it.price_cents) > 0)
    .map((it) => ({
      quantity: 1,
      price_data: {
        currency: 'eur',
        unit_amount: it.final_cents ?? it.price_cents,
        product_data: { name: it.label || 'Réservation Cazalia' },
      },
    }));
  const metadata = {
    kind: 'booking',
    user_id: String(userId),
    promo_code_id: promo ? String(promo.id) : '',
    discount_applied: String(discountCents || 0),
  };
  return stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    // Pas de `payment_method_collection` ici : Stripe le refuse hors abonnement.
    client_reference_id: String(userId),
    metadata,
    payment_intent_data: { metadata: { ...metadata } },
    line_items,
    success_url: `${base}/mon-espace?reservation=success`,
    cancel_url: `${base}/mon-espace?reservation=cancel`,
  });
}

// ── Abonnements mensuels récurrents (Stripe Subscriptions) ───────────────────

/**
 * Crée un client Stripe (réutilisé pour les futures factures d'abonnement).
 * @param {{email:string, name?:string, userId:number}} p
 * @returns {Promise<import('stripe').Stripe.Customer>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function createCustomer({ email, name, userId }) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  return stripe.customers.create({ email, name: name || undefined, metadata: { user_id: String(userId) } });
}

/**
 * Crée une session Checkout d'ABONNEMENT (mode `subscription`). Le paiement
 * récurrent mensuel est ensuite prélevé automatiquement par Stripe ; chaque
 * renouvellement émet `invoice.paid` (→ réinitialisation du quota).
 *
 * @param {object} p
 * @param {string} p.customerId Client Stripe (créé/réutilisé en amont).
 * @param {string} p.priceId Price récurrent Stripe de la formule.
 * @param {number} p.userId Membre abonné.
 * @param {string} p.tier 'ESSENTIEL'|'CONFORT'|'PREMIUM'.
 * @param {string} p.baseUrl Origine publique (URL de retour).
 * @returns {Promise<import('stripe').Stripe.Checkout.Session>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function createSubscriptionCheckoutSession({ customerId, priceId, userId, tier, baseUrl }) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  const base = String(baseUrl || '').replace(/\/$/, '');
  return stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    client_reference_id: String(userId),
    metadata: { kind: 'subscription', user_id: String(userId), tier },
    // Reporte les métadonnées sur l'abonnement lui-même : utile au webhook
    // (customer.subscription.updated/deleted ne portent pas le contexte Checkout).
    subscription_data: { metadata: { user_id: String(userId), tier } },
    line_items: [{ price: priceId, quantity: 1 }],
    // Champ « Ajouter un code promotionnel » sur la page Stripe. Contrairement au
    // tunnel de réservation, le code n'est pas pré-validé par Cazalia : la limite
    // « par personne » (métadonnée max_per_user) ne s'applique donc PAS ici, Stripe
    // ne sachant pas la gérer. Réserver les codes d'abonnement à des Promotion
    // Codes dédiés, restreints au produit de la formule.
    allow_promotion_codes: true,
    // {CHECKOUT_SESSION_ID} est remplacé littéralement par Stripe : permet au
    // retour de confirmer la session côté serveur sans attendre le webhook.
    success_url: `${base}/mon-espace?abonnement=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/tarifs?abonnement=cancel`,
  });
}

/**
 * Programme (ou annule) la résiliation d'un abonnement en FIN DE PÉRIODE payée.
 * Aucun remboursement au prorata : l'accès court jusqu'au terme déjà réglé.
 *
 * @param {string} subscriptionId Abonnement Stripe.
 * @param {boolean} cancel true = résilier au terme, false = reprendre.
 * @returns {Promise<import('stripe').Stripe.Subscription>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function setSubscriptionCancelAtPeriodEnd(subscriptionId, cancel) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  return stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: !!cancel });
}

/**
 * Prévisualise la facture de prorata générée par un upgrade immédiat.
 *
 * @param {object} p
 * @param {string} p.customerId Client Stripe.
 * @param {string} p.subscriptionId Abonnement Stripe.
 * @param {string} p.subscriptionItemId Identifiant de l'item d'abonnement à remplacer.
 * @param {string} p.newPriceId Price ID de la nouvelle formule.
 * @returns {Promise<import('stripe').Stripe.UpcomingInvoice>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function previewSubscriptionUpgrade({ customerId, subscriptionId, subscriptionItemId, newPriceId }) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  return stripe.invoices.retrieveUpcoming({
    customer: customerId,
    subscription: subscriptionId,
    subscription_details: {
      items: [{ id: subscriptionItemId, price: newPriceId }],
      proration_behavior: 'always_invoice',
    },
  });
}

/**
 * Applique un changement immédiat de formule (upgrade) avec facturation du prorata.
 *
 * @param {object} p
 * @param {string} p.subscriptionId Abonnement Stripe.
 * @param {string} p.subscriptionItemId Identifiant de l'item d'abonnement à remplacer.
 * @param {string} p.newPriceId Price ID cible.
 * @param {string} p.newTier Nom de la formule cible ('ESSENTIEL'|'CONFORT'|'PREMIUM').
 * @returns {Promise<import('stripe').Stripe.Subscription>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function updateSubscriptionTier({ subscriptionId, subscriptionItemId, newPriceId, newTier }) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  return stripe.subscriptions.update(subscriptionId, {
    items: [{ id: subscriptionItemId, price: newPriceId }],
    proration_behavior: 'always_invoice',
    payment_behavior: 'pending_if_incomplete',
    metadata: { tier: newTier },
    expand: ['latest_invoice'],
  });
}

/**
 * Programme un downgrade à la prochaine échéance de facturation via Stripe
 * Subscription Schedules (aucun prorata / mouvement monétaire immédiat).
 *
 * @param {object} p
 * @param {string} p.subscriptionId Abonnement Stripe.
 * @param {string|object|null} [p.scheduleId] Schedule existant éventuel (`sub.schedule`).
 * @param {string} p.currentPriceId Price ID actuel.
 * @param {number} p.currentPeriodStartUnix Début de période courante (secondes Unix).
 * @param {number} p.currentPeriodEndUnix Fin de période courante (secondes Unix).
 * @param {string} p.newPriceId Price ID cible.
 * @param {string} p.newTier Nom de la formule cible.
 * @returns {Promise<import('stripe').Stripe.SubscriptionSchedule>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function scheduleSubscriptionDowngrade({
  subscriptionId,
  scheduleId = null,
  currentPriceId,
  currentPeriodStartUnix,
  currentPeriodEndUnix,
  newPriceId,
  newTier,
}) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  let schedId = typeof scheduleId === 'string' ? scheduleId : scheduleId?.id || null;
  if (!schedId) {
    const sub = await stripe.subscriptions.retrieve(subscriptionId);
    schedId = typeof sub?.schedule === 'string' ? sub.schedule : sub?.schedule?.id || null;
  }
  if (!schedId) {
    const created = await stripe.subscriptionSchedules.create({ from_subscription: subscriptionId });
    schedId = created.id;
  }
  return stripe.subscriptionSchedules.update(schedId, {
    end_behavior: 'release',
    phases: [
      {
        items: [{ price: currentPriceId, quantity: 1 }],
        start_date: currentPeriodStartUnix,
        end_date: currentPeriodEndUnix,
        proration_behavior: 'none',
      },
      {
        items: [{ price: newPriceId, quantity: 1 }],
        proration_behavior: 'none',
        metadata: { tier: newTier },
      },
    ],
  });
}

/**
 * Libère un Subscription Schedule Stripe (annule un downgrade programmé).
 *
 * @param {string} scheduleId Identifiant du Subscription Schedule.
 * @returns {Promise<import('stripe').Stripe.SubscriptionSchedule>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function releaseSubscriptionSchedule(scheduleId) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  return stripe.subscriptionSchedules.release(scheduleId);
}

/**
 * Crée une session de Customer Portal (gestion CB, factures, résiliation).
 * @param {{customerId:string, baseUrl:string}} p
 * @returns {Promise<import('stripe').Stripe.BillingPortal.Session>}
 * @throws {Error} `STRIPE_NON_CONFIGURE`.
 */
export async function createBillingPortalSession({ customerId, baseUrl }) {
  const stripe = client();
  if (!stripe) { const e = new Error('STRIPE_NON_CONFIGURE'); e.code = 'STRIPE_NON_CONFIGURE'; throw e; }
  const base = String(baseUrl || '').replace(/\/$/, '');
  return stripe.billingPortal.sessions.create({ customer: customerId, return_url: `${base}/mon-espace` });
}

/**
 * Récupère un abonnement Stripe (lecture de l'état réel : statut, période, prix).
 * @param {string} subscriptionId
 * @returns {Promise<import('stripe').Stripe.Subscription|null>}
 */
export async function retrieveSubscription(subscriptionId) {
  const stripe = client();
  if (!stripe || !subscriptionId) return null;
  try { return await stripe.subscriptions.retrieve(subscriptionId); } catch { return null; }
}

/**
 * Récupère l'URL du reçu Stripe (hosted receipt) associé à un PaymentIntent.
 * Best-effort : renvoie `null` si Stripe n'est pas configuré, si le PI est absent
 * ou si l'appel échoue - la capture du reçu ne doit JAMAIS faire échouer le flux
 * de confirmation de réservation.
 *
 * @param {string|null} paymentIntentId Identifiant du PaymentIntent.
 * @returns {Promise<string|null>} URL du reçu, ou `null`.
 */
export async function getReceiptUrl(paymentIntentId) {
  if (!paymentIntentId) return null;
  const stripe = client();
  if (!stripe) return null;
  try {
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
    const charge = pi?.latest_charge;
    return (charge && typeof charge === 'object' ? charge.receipt_url : null) || null;
  } catch {
    return null;
  }
}

/**
 * Déclenche un remboursement sur Stripe pour un PaymentIntent donné.
 * Ne lève pas d'exception : renvoie `{ ok: false, error, code }` en cas
 * d'échec ou de configuration manquante afin de ne jamais bloquer l'annulation.
 *
 * @param {{paymentIntentId:string|null, amountCents:number, idempotencyKey?:string, reason?:string, metadata?:Record<string,string>}} p
 * @returns {Promise<{ok:boolean, refundId?:string, status?:string, amount?:number, error?:string, code?:string}>}
 */
export async function refundPaymentIntent({
  paymentIntentId,
  amountCents,
  idempotencyKey = undefined,
  reason = 'requested_by_customer',
  metadata = {},
}) {
  if (!paymentIntentId) return { ok: false, code: 'PAYMENT_INTENT_ABSENT', error: 'Aucun PaymentIntent associé' };
  const amount = Math.round(Number(amountCents));
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, code: 'MONTANT_INVALIDE', error: 'Montant de remboursement invalide' };
  }
  const stripe = client();
  if (!stripe) return { ok: false, code: 'STRIPE_NON_CONFIGURE', error: 'Stripe non configuré' };
  try {
    const refund = await stripe.refunds.create(
      { payment_intent: paymentIntentId, amount, reason, metadata },
      idempotencyKey ? { idempotencyKey } : undefined
    );
    return { ok: true, refundId: refund.id, status: refund.status, amount: refund.amount };
  } catch (err) {
    return { ok: false, code: err?.code || 'STRIPE_REFUND_FAILED', error: err?.message || 'Échec du remboursement Stripe' };
  }
}

/**
 * Clôt une session Checkout encore ouverte (tentative de paiement caduque).
 * Sans effet si la session est déjà expirée ou payée - l'appelant ignore l'échec.
 *
 * @param {string} sessionId Session Checkout Stripe.
 * @returns {Promise<import('stripe').Stripe.Checkout.Session|null>}
 */
export async function expireCheckoutSession(sessionId) {
  const stripe = client();
  if (!stripe || !sessionId) return null;
  return stripe.checkout.sessions.expire(sessionId);
}

/**
 * Récupère une session Checkout (pour la réconciliation d'une commande restée
 * `pending` : vérifier a posteriori si le paiement a finalement abouti).
 *
 * @param {string} sessionId Session Checkout Stripe.
 * @returns {Promise<import('stripe').Stripe.Checkout.Session|null>}
 */
export async function retrieveCheckoutSession(sessionId) {
  const stripe = client();
  if (!stripe) return null;
  try {
    return await stripe.checkout.sessions.retrieve(sessionId);
  } catch {
    return null;
  }
}

/**
 * Vérifie et décode un événement de webhook Stripe à partir du CORPS BRUT.
 * La signature garantit que l'appel provient bien de Stripe (et non d'un POST forgé).
 *
 * @param {Buffer|string} rawBody Corps brut de la requête (non parsé en JSON).
 * @param {string} signature En-tête `Stripe-Signature`.
 * @returns {import('stripe').Stripe.Event}
 * @throws {Error} Si la signature est invalide ou Stripe non configuré.
 */
export function constructEvent(rawBody, signature) {
  const stripe = client();
  const { webhookSecret } = getStripe();
  if (!stripe || !webhookSecret) throw new Error('STRIPE_NON_CONFIGURE');
  return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
}
