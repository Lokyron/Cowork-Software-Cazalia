import { Router } from 'express';
import { db } from '../db.js';
import { syncContact } from '../lib/newsletter.js';
import { getBrevo } from '../lib/settings.js';
import { rateLimit } from '../security.js';

export const newsletterRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Même posture anti-abus que les prospects : limitation par IP + champ piège.
const subscribeLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 6 });

/**
 * POST /api/newsletter/subscribe - inscription publique à la newsletter.
 *
 * Aucun compte requis. Protections : champ piège (`website`) et limitation de
 * débit. Le consentement est obligatoire (RGPD). Le contact est ajouté à la
 * liste newsletter Brevo configurée en admin.
 *
 * @returns 201 `{ok:true}` · 400 `EMAIL_INVALIDE`/`CONSENTEMENT_REQUIS`
 *          · 503 `NEWSLETTER_INDISPONIBLE` (Brevo/liste non configurés) · 429 `TROP_DE_TENTATIVES`
 */
newsletterRouter.post('/newsletter/subscribe', subscribeLimiter, async (req, res) => {
  // Piège à robots : un humain ne remplit pas ce champ. Succès factice.
  if (req.body && String(req.body.website || '').trim() !== '') {
    return res.status(201).json({ ok: true });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  const consent = req.body?.consent === true || req.body?.consent === 1 || req.body?.consent === 'on';
  const firstName = String(req.body?.first_name || '').trim().slice(0, 80);
  if (!EMAIL_RE.test(email) || email.length > 160) return res.status(400).json({ error: 'EMAIL_INVALIDE' });
  if (!consent) return res.status(400).json({ error: 'CONSENTEMENT_REQUIS' });

  const { configured, newsletterListId } = getBrevo();
  if (!configured || !newsletterListId) {
    return res.status(503).json({ error: 'NEWSLETTER_INDISPONIBLE' });
  }

  const r = await syncContact({ email, subscribed: true, firstName, includeContactsList: false });
  if (!r.synced && (r.reason === 'BREVO_NON_CONFIGURE' || r.reason === 'NEWSLETTER_NON_CONFIGUREE')) {
    return res.status(503).json({ error: 'NEWSLETTER_INDISPONIBLE' });
  }

  // Enregistrement local dans `newsletter_subscribers` pour le ciblage interne des campagnes.
  db.prepare(
    `INSERT INTO newsletter_subscribers (email, first_name, subscribed, source, created_at, updated_at)
     VALUES (?, ?, 1, 'public', datetime('now'), datetime('now'))
     ON CONFLICT(email) DO UPDATE SET
       first_name = COALESCE(NULLIF(excluded.first_name, ''), newsletter_subscribers.first_name),
       subscribed = 1,
       updated_at = datetime('now')`
  ).run(email, firstName || null);

  // Autres échecs Brevo : best-effort, on confirme quand même au visiteur (l'échec
  // est journalisé côté serveur) pour ne pas exposer d'état technique.
  return res.status(201).json({ ok: true });
});
