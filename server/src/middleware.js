import { config } from './config.js';
import { resolveSession } from './auth.js';
import { securityEvent } from './lib/audit.js';

/**
 * Résout le cookie de session et attache `req.user` (ou `null`).
 * Aucun contrôle d'accès ici : l'identité est établie, l'autorisation est
 * décidée par `requireAuth` / `requireAdmin` sur chaque route.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 * @returns {void}
 */
export function attachUser(req, _res, next) {
  const sid = req.cookies?.[config.cookieName];
  req.user = resolveSession(sid) || null;
  next();
}

/**
 * Exige une session valide.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {void} Répond 401 `NON_AUTHENTIFIE` si aucune session n'est établie.
 */
export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'NON_AUTHENTIFIE' });
  next();
}

/**
 * Exige une session dont le rôle est `admin`.
 *
 * Le rôle est relu à CHAQUE requête depuis la base (`resolveSession` joint la
 * table `users`) : une rétrogradation prend effet immédiatement, sans attendre
 * l'expiration de la session. Toute tentative d'accès refusée est journalisée.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {void} Répond 401 `NON_AUTHENTIFIE` ou 403 `INTERDIT`.
 */
export function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'NON_AUTHENTIFIE' });
  if (req.user.role !== 'admin') {
    securityEvent('acces_admin_refuse', { userId: req.user.id, ip: req.ip, chemin: req.originalUrl });
    return res.status(403).json({ error: 'INTERDIT' });
  }
  next();
}

const PASSWORD_CHANGE_EXEMPT_PATHS = new Set([
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/change-password',
  '/api/health',
]);

/**
 * Bloque les requêtes API authentifiées tant que l'utilisateur doit changer son
 * mot de passe (`must_change_password === true`), sauf les routes indispensables
 * au changement de mot de passe, à la session courante et à la santé du service.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {void}
 */
export function requirePasswordChanged(req, res, next) {
  if (!req.user?.must_change_password) return next();
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  if (PASSWORD_CHANGE_EXEMPT_PATHS.has(path)) return next();
  return res.status(403).json({
    error: 'MOT_DE_PASSE_A_CHANGER',
    message: 'Vous devez modifier votre mot de passe avant de continuer.',
  });
}

// Traduit les erreurs métier (e.code) en statut HTTP cohérent.
const CODE_TO_STATUS = {
  COMPLET: 409,
  CREDITS_INSUFFISANTS: 402,
  CRENEAU_INVALIDE: 400,
  CRENEAU_PASSE: 400,
  DATE_INVALIDE: 400,
  MOIS_INVALIDE: 400,
  MOIS_HORS_FENETRE: 400,
  RESERVATION_ID_INVALIDE: 400,
  MONTANT_INVALIDE: 400,
  ESPACE_INTROUVABLE: 404,
  ESPACE_RESERVATIONS_ACTIVES: 409,
  ESPACE_DEJA_EXISTANT: 409,
  RESA_INTROUVABLE: 404,
  DEJA_ANNULEE: 409,
  INTERDIT: 403,
  EMAIL_DEJA_PRIS: 409,
  IDENTIFIANTS_INVALIDES: 401,
  CHAMPS_INVALIDES: 400,
  MOT_DE_PASSE_FAIBLE: 400,
  MOT_DE_PASSE_ACTUEL_INVALIDE: 400,
  MOT_DE_PASSE_A_CHANGER: 403,
  UTILISATEUR_INTROUVABLE: 404,
  TOKEN_INVALIDE: 400,
  CONFIRMATION_INVALIDE: 400,
  DERNIER_ADMIN: 409,
  AUCUN_CRENEAU: 400,
  HORS_HORAIRES: 400,
  PANIER_VIDE: 400,
  EMAIL_INVALIDE: 400,
  TELEPHONE_INVALIDE: 400,
  SIREN_INVALIDE: 400,
  CONSENTEMENT_REQUIS: 400,
  STATUT_INVALIDE: 400,
  PROSPECT_INTROUVABLE: 404,
  TROP_DE_TENTATIVES: 429,
  MOT_DE_PASSE_INVALIDE: 400,
  ORIGINE_INTERDITE: 403,
  PERIODE_INVALIDE: 400,
  TROP_DE_CRENEAUX: 400,
  PANIER_PLEIN: 409,
  ESPACE_NON_RESERVABLE: 409,
  TARIF_INDISPONIBLE: 400,
  CRENEAU_FORFAIT_INVALIDE: 400,
  ABONNEMENT_INDISPONIBLE: 409,
  STRIPE_CLE_PUBLIQUE_MANQUANTE: 503,
  METHODE_PAIEMENT_INVALIDE: 400,
  ABONNEMENT_STRIPE_ACTIF: 409,
  ABONNEMENT_ADMIN: 409,
  AUCUN_CHANGEMENT_PROGRAMME: 409,
  MEME_FORMULE: 400,
  DATE_EXPIRATION_PASSEE: 400,
  TIER_INVALIDE: 400,
  DEJA_ABONNE: 409,
  AUCUN_ABONNEMENT: 409,
  EMAIL_NON_VERIFIE: 403,
  // Indisponibilité du service d'envoi (pas une faute de l'utilisateur).
  EMAIL_ENVOI_IMPOSSIBLE: 503,
  SUJET_INVALIDE: 400,
  // Bloc « Votre besoin » du bureau privatif : postes, durée ou date de début invalides.
  BESOIN_INVALIDE: 400,
  PROMO_DEJA_EXISTANT: 409,
  PROMO_INTROUVABLE: 404,
  PROMO_INACTIVE: 400,
  PROMO_PAS_ENCORE_ACTIF: 400,
  PROMO_EXPIREE: 400,
  GOOGLE_NON_CONFIGURE: 503,
  GOOGLE_OAUTH_INVALIDE: 400,
  CRENEAU_DEJA_REPRIS: 409,
  ELEMENT_INTROUVABLE: 404,
  ELEMENT_EXPIRE: 410,
  UTILISATEUR_DANS_CORBEILLE: 409,
  FERMETURE_EXISTANTE: 409,
  PROMO_EPUISE: 400,
  PROMO_DEJA_UTILISE: 400,
  PROMO_NON_CUMULABLE: 400,
  PROMO_NON_APPLICABLE: 400,
  // Confirmation d'un Checkout d'abonnement au retour de Stripe.
  SESSION_INTROUVABLE: 404,
  SESSION_AUTRE_UTILISATEUR: 403,
  SESSION_INVALIDE: 400,
};

/**
 * Traduit une erreur métier en réponse HTTP.
 *
 * Seul le CODE d'erreur (et un éventuel message explicite sûr sur `err.details`
 * ou sur un code métier répertorié) est renvoyé au client - jamais un message
 * technique brut ni la pile d'appels, qui exposeraient chemins de fichiers,
 * requêtes SQL et versions (CWE-209). Un code inconnu retombe sur `fallbackStatus`.
 *
 * @param {import('express').Response} res
 * @param {Error & {code?: string, details?: string}} err Erreur levée par la couche métier.
 * @param {number} [fallbackStatus] Statut par défaut si le code n'est pas répertorié.
 * @param {Record<string, unknown>} [extra] Champs supplémentaires à joindre (ex. `slot_index`).
 * @returns {import('express').Response}
 */
export function sendBusinessError(res, err, fallbackStatus = 400, extra) {
  const code = err.code || 'ERREUR';
  const isKnownCode = Boolean(CODE_TO_STATUS[code]);
  const status = CODE_TO_STATUS[code] || fallbackStatus;
  // Une erreur dont le code n'est PAS un code métier répertorié n'a pas été
  // prévue : exception SQLite, erreur du SDK Stripe, bogue. Le client ne reçoit
  // toujours que le code (jamais le message ni la pile, cf. CWE-209), mais le
  // serveur la journalise, sans quoi ce genre de panne reste invisible.
  if (!isKnownCode) {
    securityEvent('erreur_inattendue', {
      code,
      message: String(err?.message || '').slice(0, 300),
      route: `${res.req?.method || '?'} ${res.req?.originalUrl || '?'}`,
      stack: String(err?.stack || '').split('\n').slice(1, 4).join(' | ').slice(0, 500),
    });
  }
  const details = err?.details
    || (isKnownCode && err?.message && err.message !== code ? err.message : null);
  return res.status(status).json({
    error: code,
    ...(details ? { message: details } : {}),
    ...(extra || {}),
  });
}
