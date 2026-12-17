import { Router } from 'express';
import { resolveCheckoutBaseUrl } from '../lib/stripe.js';
import {
  startSubscriptionCheckout, confirmSubscriptionCheckout, startBillingPortal, getSubscriptionSummary, setCancellation,
  previewPlanChange, changePlan, cancelPendingDowngrade,
  getSubscriptionInvoices, getSubscriptionPaymentMethod, createSubscriptionSetupIntent, saveSubscriptionPaymentMethod,
} from '../lib/subscriptions.js';
import { requireAuth, sendBusinessError } from '../middleware.js';

export const subscriptionsRouter = Router();

/**
 * POST /api/subscriptions/checkout - lance la souscription d'une formule.
 * Crée (ou réutilise) le client Stripe puis une session Checkout `subscription`.
 * @returns 200 `{url}` · 400 `TIER_INVALIDE` · 409 `ABONNEMENT_INDISPONIBLE`/`DEJA_ABONNE`
 */
subscriptionsRouter.post('/subscriptions/checkout', requireAuth, async (req, res) => {
  try {
    const tier = String(req.body?.tier || '').toUpperCase();
    const baseUrl = resolveCheckoutBaseUrl(req);
    res.json(await startSubscriptionCheckout(req.user.id, tier, baseUrl));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/subscriptions/confirm - confirme l'abonnement au retour du Checkout
 * (session relue chez Stripe, propriété vérifiée) sans attendre le webhook.
 * @returns 200 `{subscription}` · 202 `{status:'pending'}` · 400 `SESSION_INVALIDE` ·
 *          403 `SESSION_AUTRE_UTILISATEUR` · 404 `SESSION_INTROUVABLE` · 409 `ABONNEMENT_INDISPONIBLE`
 */
subscriptionsRouter.post('/subscriptions/confirm', requireAuth, async (req, res) => {
  try {
    const sessionId = req.body?.session_id;
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      return res.status(400).json({ error: 'SESSION_INVALIDE' });
    }
    const out = await confirmSubscriptionCheckout(req.user.id, sessionId.trim());
    if (out.status === 'activated') return res.json({ subscription: out.subscription });
    if (out.status === 'pending') return res.status(202).json({ status: 'pending' });
    if (out.status === 'invalid') return res.status(400).json({ error: 'SESSION_INVALIDE' });
    return res.status(404).json({ error: 'SESSION_INTROUVABLE' });
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/subscriptions/portal - ouvre le Customer Portal Stripe (gestion CB,
 * factures, résiliation).
 * @returns 200 `{url}` · 409 `AUCUN_ABONNEMENT`/`ABONNEMENT_INDISPONIBLE`
 */
subscriptionsRouter.post('/subscriptions/portal', requireAuth, async (req, res) => {
  try {
    const baseUrl = resolveCheckoutBaseUrl(req);
    res.json(await startBillingPortal(req.user.id, baseUrl));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/subscriptions/cancel - résilie l'abonnement de l'appelant.
 *
 * Effet AU TERME de la période déjà payée (`cancel_at_period_end`) : l'accès
 * court jusque-là et aucun remboursement au prorata n'est effectué.
 *
 * @returns 200 `{cancel_at_period_end, current_period_end}` · 409 `AUCUN_ABONNEMENT`/`ABONNEMENT_INDISPONIBLE`
 */
subscriptionsRouter.post('/subscriptions/cancel', requireAuth, async (req, res) => {
  try {
    res.json(await setCancellation(req.user.id, true));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/subscriptions/resume - revient sur une résiliation programmée.
 * @returns 200 `{cancel_at_period_end, current_period_end}` · 409 `AUCUN_ABONNEMENT`/`ABONNEMENT_INDISPONIBLE`
 */
subscriptionsRouter.post('/subscriptions/resume', requireAuth, async (req, res) => {
  try {
    res.json(await setCancellation(req.user.id, false));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * GET /api/subscriptions/me - résumé de l'abonnement de l'appelant (jauge quota).
 * @returns 200 `{tier, status, current_period_end, cancel_at_period_end, quota_used, quota_total}`
 */
subscriptionsRouter.get('/subscriptions/me', requireAuth, (req, res) => {
  try { res.json(getSubscriptionSummary(req.user.id)); } catch (err) { sendBusinessError(res, err); }
});

/**
 * GET /api/subscriptions/preview-change?tier=... - prévisualise un changement de formule.
 */
subscriptionsRouter.get('/subscriptions/preview-change', requireAuth, async (req, res) => {
  try {
    const tier = String(req.query?.tier || '').toUpperCase();
    res.json(await previewPlanChange(req.user.id, tier));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/subscriptions/change - exécute un upgrade immédiat ou programme un downgrade.
 */
subscriptionsRouter.post('/subscriptions/change', requireAuth, async (req, res) => {
  try {
    const tier = String(req.body?.tier || '').toUpperCase();
    res.json(await changePlan(req.user.id, tier));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * DELETE /api/subscriptions/pending-change - annule un downgrade programmé.
 */
subscriptionsRouter.delete('/subscriptions/pending-change', requireAuth, async (req, res) => {
  try {
    res.json(await cancelPendingDowngrade(req.user.id));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * GET /api/subscriptions/invoices - historique des factures Stripe du membre.
 */
subscriptionsRouter.get('/subscriptions/invoices', requireAuth, async (req, res) => {
  try {
    res.json(await getSubscriptionInvoices(req.user.id));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * GET /api/subscriptions/payment-method - carte bancaire enregistrée chez Stripe.
 */
subscriptionsRouter.get('/subscriptions/payment-method', requireAuth, async (req, res) => {
  try {
    res.json(await getSubscriptionPaymentMethod(req.user.id));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/subscriptions/setup-intent - prépare un SetupIntent pour Stripe Elements.
 */
subscriptionsRouter.post('/subscriptions/setup-intent', requireAuth, async (req, res) => {
  try {
    res.json(await createSubscriptionSetupIntent(req.user.id));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/subscriptions/payment-method - enregistre la nouvelle carte par défaut.
 */
subscriptionsRouter.post('/subscriptions/payment-method', requireAuth, async (req, res) => {
  try {
    res.json(await saveSubscriptionPaymentMethod(req.user.id, req.body?.payment_method_id));
  } catch (err) {
    if (err.code === 'STRIPE_NON_CONFIGURE') return res.status(409).json({ error: 'ABONNEMENT_INDISPONIBLE' });
    sendBusinessError(res, err);
  }
});
