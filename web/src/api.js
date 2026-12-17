// Petit client fetch. Cookie de session envoyé automatiquement (same-origin / proxy).

// Compteur d'écritures : +1 à la fin de TOUT appel non-GET (réussi ou refusé), car une
// écriture (ajout au panier, réservation, déplacement, annulation) peut changer les
// disponibilités. Les caches de lecture dérivés (le calendrier du sélecteur de date)
// s'en servent pour savoir que ce qu'ils ont gardé n'est plus fiable, sans mécanisme
// d'événements à brancher écran par écran. `dataVersion()` ne mesure que les écritures
// faites depuis CET onglet ; celles des autres onglets / membres restent couvertes par
// la durée de fraîcheur propre à chaque cache.
let writeCount = 0;
export const dataVersion = () => writeCount;

async function request(method, url, body) {
  const opts = {
    method,
    credentials: 'same-origin',
    headers: {},
  };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${url}`, opts);
  } finally {
    if (method !== 'GET') writeCount += 1;
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* réponse sans corps */
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP_${res.status}`);
    err.code = data && data.error;
    err.status = res.status;
    err.data = data;
    err.serverMessage = (data && (data.message || data.details)) || null;
    err.details = (data && (data.details || data.message)) || null;
    throw err;
  }
  return data;
}

/**
 * Envoi d'un fichier binaire (photo). Le corps est le fichier BRUT, sans
 * multipart : l'API le reçoit tel quel et en déduit le format par sa signature.
 *
 * @param {string} url Chemin relatif à `/api`.
 * @param {Blob} blob Contenu de l'image (déjà réduite par `lib/image.js`).
 * @param {string} name Nom d'origine, repris pour nommer le fichier stocké.
 * @returns {Promise<object>}
 */
async function upload(url, blob, name) {
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`/api${url}${sep}name=${encodeURIComponent(name)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': blob.type || 'image/jpeg' },
    body: blob,
  });
  let data = null;
  try { data = await res.json(); } catch { /* réponse sans corps */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP_${res.status}`);
    err.code = data && data.error;
    err.status = res.status;
    err.data = data;
    err.serverMessage = (data && (data.message || data.details)) || null;
    err.details = (data && (data.details || data.message)) || null;
    // 413 : le corps a été coupé par Express avant d'arriver à la route, il n'y
    // a donc pas de code applicatif à afficher.
    if (res.status === 413) err.code = 'FICHIER_TROP_LOURD';
    throw err;
  }
  return data;
}

export const api = {
  upload,
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body),
  put: (url, body) => request('PUT', url, body),
  patch: (url, body) => request('PATCH', url, body),
  del: (url, body) => request('DELETE', url, body),
};

// Messages d'erreur FR à partir des codes renvoyés par l'API (brief §8).
const MESSAGES = {
  COMPLET: 'Ce créneau est complet.',
  PAIEMENT_INDISPONIBLE: 'Le paiement en ligne n’est pas disponible pour le moment.',
  ESPACE_NON_RESERVABLE: 'Cet espace ne se réserve pas en ligne.',
  ESPACE_INTROUVABLE: 'Cet espace n’est plus disponible. Rechargez la page.',
  ESPACE_RESERVATIONS_ACTIVES: 'Impossible de supprimer cet espace : il possède encore des réservations confirmées à venir.',
  ESPACE_DEJA_EXISTANT: 'Un espace actif porte déjà ce nom.',
  ABONNEMENT_INDISPONIBLE: 'La souscription en ligne n’est pas disponible pour le moment.',
  STRIPE_CLE_PUBLIQUE_MANQUANTE: 'La clé publique Stripe n’est pas encore configurée sur le serveur.',
  METHODE_PAIEMENT_INVALIDE: 'Moyen de paiement invalide.',
  ABONNEMENT_STRIPE_ACTIF: 'Ce membre possède déjà un abonnement payant géré via Stripe.',
  DATE_EXPIRATION_PASSEE: 'La date d’échéance doit être dans le futur.',
  TIER_INVALIDE: 'Formule d’abonnement invalide.',
  DEJA_ABONNE: 'Vous avez déjà un abonnement actif. Gérez-le depuis votre espace client.',
  AUCUN_ABONNEMENT: 'Aucun abonnement à gérer.',
  PANIER_VIDE: 'Votre panier est vide.',
  COMMANDE_INTROUVABLE: 'Cette commande n’est plus en attente.',
  PAIEMENT_NON_ABOUTI: 'Stripe indique que ce paiement n’a pas abouti : la commande peut être close.',
  TARIF_INDISPONIBLE: 'Cette formule n’est pas proposée pour cet espace.',
  CRENEAU_FORFAIT_INVALIDE: 'Ce créneau ne correspond pas au forfait choisi (demi-journée / journée).',
  CRENEAU_INVALIDE: 'Créneau invalide (fin avant début).',
  CRENEAU_PASSE: 'Ce créneau est déjà passé.',
  DATE_INVALIDE: 'Date invalide.',
  HORAIRE_INVALIDE: 'Plage horaire invalide (l’heure de fin doit être postérieure à l’heure de début).',
  IDENTIFIANTS_INVALIDES: 'Email ou mot de passe incorrect.',
  EMAIL_DEJA_PRIS: 'Cet email est déjà utilisé.',
  CHAMPS_INVALIDES: 'Champs manquants ou invalides.',
  SIREN_INVALIDE: 'Numéro SIREN / SIRET invalide (9 ou 14 chiffres attendus).',
  CGU_NON_ACCEPTEES: 'Vous devez accepter les CGU pour créer un compte.',
  STRIPE_NON_CONFIGURE: 'Le paiement en ligne n’est pas disponible pour le moment.',
  PROMO_TYPE_INVALIDE: 'Type de réduction invalide.',
  PROMO_VALEUR_INVALIDE: 'Valeur de réduction invalide.',
  PROMO_TARIF_INVALIDE: 'Formule de restriction invalide.',
  PROMO_LIMITE_INVALIDE: 'Nombre d’utilisations invalide.',
  PROMO_DATE_INVALIDE: 'Date d’expiration invalide.',
  PROMO_DATE_PASSEE: 'La date d’expiration doit être dans le futur.',
  PROMO_CODE_INVALIDE: 'Code invalide (3 à 40 caractères : lettres, chiffres, tiret, souligné).',
  PROMO_CODE_EXISTE: 'Ce code existe déjà.',
  PROMO_INTROUVABLE: 'Ce code promo n’existe pas.',
  PROMO_INACTIVE: 'Ce code promo n’est plus actif.',
  PROMO_PAS_ENCORE_ACTIF: 'Ce code promo n’est pas encore actif.',
  PROMO_EXPIREE: 'Ce code promo a expiré.',
  PROMO_NON_APPLICABLE: 'Ce code ne s’applique pas aux formules de votre panier.',
  PROMO_NON_CUMULABLE: 'Ce code promo n’est pas cumulable avec votre remise abonné.',
  PROMO_EPUISE: 'Ce code promo a atteint son nombre maximal d’utilisations.',
  PROMO_DEJA_UTILISE: 'Vous avez déjà utilisé ce code promo.',
  PROMO_DEJA_EXISTANT: 'Un code promo avec ce libellé existe déjà.',
  PROMO_CHAMPS_INVALIDES: 'Paramètres du code promo invalides.',
  EMAIL_NON_VERIFIE: 'Validez votre adresse e-mail avant de réserver : cliquez sur le lien reçu à l’inscription, ou demandez-en un nouveau avec « Renvoyer le lien ».',
  EMAIL_ENVOI_IMPOSSIBLE: 'Le message n’a pas pu partir pour le moment. Contactez l’établissement : nous validerons votre adresse pour vous.',
  TROP_DE_TENTATIVES: 'Trop de tentatives. Réessayez plus tard.',
  NON_AUTHENTIFIE: 'Veuillez vous connecter.',
  INTERDIT: 'Action non autorisée.',
  MONTANT_INVALIDE: 'Montant invalide.',
  DEJA_ANNULEE: 'Réservation déjà annulée.',
  MOT_DE_PASSE_FAIBLE:
    'Mot de passe trop faible : au moins 10 caractères, avec 3 types parmi minuscule, ' +
    'majuscule, chiffre et caractère spécial.',
  MOT_DE_PASSE_INVALIDE: 'Mot de passe invalide (longueur non acceptée).',
  MOT_DE_PASSE_ACTUEL_INVALIDE: 'Mot de passe actuel incorrect.',
  UTILISATEUR_INTROUVABLE: 'Utilisateur introuvable.',
  TOKEN_INVALIDE: 'Lien invalide ou expiré.',
  CONFIRMATION_INVALIDE: 'Veuillez taper SUPPRIMER pour confirmer.',
  DERNIER_ADMIN: 'Impossible de supprimer le dernier administrateur.',
  CODE_2FA_INVALIDE: 'Code de vérification incorrect.',
  SETUP_2FA_REQUIS: 'Configuration de la 2FA requise.',
  HORS_HORAIRES: "Ce créneau est hors des horaires d'ouverture.",
  TROP_DE_CRENEAUX: 'Trop de créneaux sélectionnés en une seule fois.',
  PANIER_PLEIN: 'Votre panier contient déjà trop de lignes.',
  PERIODE_INVALIDE: 'Période invalide (dates incorrectes ou intervalle trop large).',
  DATE_INVALIDE: 'Date invalide.',
  HORAIRE_INVALIDE: 'Plage horaire invalide (l’heure de fin doit être postérieure à l’heure de début).',
  FERMETURE_INTROUVABLE: 'Fermeture introuvable.',
  ORIGINE_INTERDITE: 'Requête bloquée pour raison de sécurité. Rechargez la page.',
  ROUTE_INTROUVABLE: 'Ressource introuvable.',
  AUCUN_DESTINATAIRE: 'Aucun destinataire sélectionné.',
  CONTENU_REQUIS: 'Choisissez un template ou saisissez un sujet et un corps.',
  TEMPLATE_INTROUVABLE: 'Template introuvable.',
  SMTP_NON_CONFIGURE: 'SMTP non configuré.',
  BREVO_NON_CONFIGURE: "Brevo non configuré : renseignez la clé d'API et l'adresse d'expédition.",
  CONNEXION_ECHOUEE: 'Connexion au fournisseur impossible (identifiants ou réseau).',
  ENVOI_ECHOUE: "L'envoi a été refusé par le fournisseur.",
  QUOTA_JOURNALIER_ATTEINT: "Plafond d'envois du jour atteint.",
  QUOTA_RESERVE_TRANSACTIONNEL: "Plafond commercial atteint : la fin du quota est réservée aux e-mails de réservation et de mot de passe.",
  URL_NON_PUBLIQUE: "L'adresse publique du site n'est pas joignable depuis Internet : déclarez l'URL à la main dans Brevo.",
  DECLARATION_ECHOUEE: "Brevo a refusé la déclaration automatique : recopiez l'URL à la main.",
  OPT_OUT: 'Le membre a refusé les communications.',
  FORMAT_NON_SUPPORTE: 'Format non reconnu : utilisez une photo JPEG, PNG ou WebP.',
  FICHIER_TROP_LOURD: 'Photo trop lourde, même après réduction.',
  FICHIER_INTROUVABLE: 'Photo introuvable.',
  EMPLACEMENT_INCONNU: 'Emplacement inconnu.',
  CORPS_VIDE: 'Aucune donnée reçue.',
  DOSSIER_NON_INSCRIPTIBLE: "Le dossier des photos n'est pas accessible en écriture sur le serveur : vérifiez le volume monté et son propriétaire.",
  EMAIL_INVALIDE: 'Adresse e-mail invalide.',
  TELEPHONE_INVALIDE: 'Numéro de téléphone invalide.',
  SUJET_INVALIDE: 'Merci de choisir un sujet dans la liste.',
  BESOIN_INVALIDE: 'Merci de vérifier votre besoin : nombre de postes (1 à 50), durée et date de début (aujourd\'hui ou plus tard).',
  CONSENTEMENT_REQUIS: 'Merci de cocher la case de consentement.',
  STATUT_INVALIDE: 'Statut invalide.',
  PROSPECT_INTROUVABLE: 'Contact introuvable.',
  TROP_DE_TENTATIVES: 'Trop de tentatives. Réessayez dans quelques minutes.',
  GOOGLE_NON_CONFIGURE: "La connexion avec Google n'est pas encore activée.",
  GOOGLE_ANNULE: 'Connexion avec Google annulée.',
  GOOGLE_OAUTH_INVALIDE: 'La connexion avec Google a échoué. Merci de réessayer.',
  CRENEAU_DEJA_REPRIS: 'Restauration impossible : ce créneau a déjà été repris par une autre réservation.',
  ELEMENT_INTROUVABLE: 'Élément introuvable dans la corbeille.',
  ELEMENT_EXPIRE: 'Cet élément a dépassé le délai de 30 jours et a expiré.',
  UTILISATEUR_DANS_CORBEILLE: "Le membre associé est dans la corbeille : restaurez-le d'abord.",
  FERMETURE_EXISTANTE: 'Une fermeture existe déjà sur cette période.',
  CAMPAGNE_INTROUVABLE: 'Brouillon ou campagne introuvable.',
  BETA_PLAFOND_DESTINATAIRES: 'Mode bêta actif : cet envoi dépasse le plafond de destinataires autorisé.',
  BETA_ALLOWLIST: 'Exclu par la liste blanche bêta.',
};
// Un code inconnu est affiché tel quel entre parenthèses : sans lui, une panne
// imprévue devient indiscernable de toutes les autres pour qui la signale. Le
// code transite déjà en clair dans la réponse de l'API : rien de plus n'est exposé.
export function msg(code, serverMessage) {
  if (serverMessage) return serverMessage;
  if (MESSAGES[code]) return MESSAGES[code];
  return code ? `Une erreur est survenue (${code}).` : 'Une erreur est survenue.';
}
