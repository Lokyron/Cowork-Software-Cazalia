import { db } from '../db.js';
import { hashPassword, destroyUserSessions } from '../auth.js';
import { fail } from './errors.js';
import { markUnverified } from './emailVerification.js';
import { generateRandomPassword } from './passwords.js';
import { deleteContactFromBrevo } from './newsletter.js';
import { sendAccountDeletionConfirmedEmail } from './mailer.js';

const getById = db.prepare(`SELECT * FROM users WHERE id = ?`);
const emailTaken = db.prepare(`SELECT id FROM users WHERE email = ? AND id <> ?`);
const countAdmins = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`);
const emailExists = db.prepare(`SELECT id FROM users WHERE email = ?`);
const insertStmt = db.prepare(
  // Compte créé par la gestionnaire : elle saisit l'adresse d'un membre qu'elle connaît,
  // elle est donc considérée comme vérifiée (email_verified = 1).
  `INSERT INTO users (email, display_name, first_name, last_name, phone, billing_address, password_hash, role, must_change_password, email_verified)
   VALUES (@email, @display_name, @first_name, @last_name, @phone, @billing_address, @password_hash, @role, 1, 1)`
);
const updateStmt = db.prepare(
  `UPDATE users SET
      first_name       = @first_name,
      last_name        = @last_name,
      email            = @email,
      phone            = @phone,
      billing_address  = @billing_address,
      client_type      = @client_type,
      siren            = @siren,
      company_name     = @company_name,
      vat_number       = @vat_number,
      role             = @role,
      display_name     = @display_name,
      notify_booking   = @notify_booking,
      notify_marketing = @notify_marketing
    WHERE id = @id`
);

const updateProfileStmt = db.prepare(
  `UPDATE users SET
      first_name = @first_name, last_name = @last_name, email = @email, phone = @phone,
      display_name = @display_name, company_name = @company_name, vat_number = @vat_number,
      billing_address = @billing_address, notify_booking = @notify_booking, notify_marketing = @notify_marketing
    WHERE id = @id`
);

const completeProfileStmt = db.prepare(
  `UPDATE users SET
      first_name        = @first_name,
      last_name         = @last_name,
      display_name      = @display_name,
      phone             = @phone,
      billing_address   = @billing_address,
      cgu_accepted_at   = COALESCE(cgu_accepted_at, @cgu_accepted_at),
      profile_completed = 1
    WHERE id = @id`
);

/**
 * Profil complet d'un utilisateur pour la page « Mon compte ».
 * L'empreinte de mot de passe et le secret TOTP ne sont jamais inclus.
 *
 * @param {number} userId Utilisateur concerné.
 * @returns {object} Champs de profil exposables au client.
 * @throws {Error} `UTILISATEUR_INTROUVABLE`.
 */
export function getProfile(userId) {
  const u = getById.get(userId);
  if (!u) throw fail('UTILISATEUR_INTROUVABLE');
  return {
    id: u.id, email: u.email, first_name: u.first_name, last_name: u.last_name, phone: u.phone,
    display_name: u.display_name, company_name: u.company_name, vat_number: u.vat_number,
    billing_address: u.billing_address,
    notify_booking: !!u.notify_booking, notify_marketing: !!u.notify_marketing,
    role: u.role, totp_enabled: !!u.totp_enabled, email_verified: !!u.email_verified,
  };
}

/**
 * Mise à jour du profil par l'utilisateur lui-même.
 *
 * Le champ `role` est délibérément ABSENT de la requête SQL : même si le client
 * envoie `{"role":"admin"}`, la valeur est ignorée. C'est le point de blocage
 * de l'élévation de privilèges verticale par assignation de masse (CWE-915).
 *
 * @param {number} userId Utilisateur authentifié (jamais issu du corps de requête).
 * @param {Record<string, unknown>} body Champs soumis.
 * @returns {object} Profil après mise à jour.
 * @throws {Error} `UTILISATEUR_INTROUVABLE`, `CHAMPS_INVALIDES`, `EMAIL_DEJA_PRIS`.
 */
export function updateOwnProfile(userId, body) {
  const u = getById.get(userId);
  if (!u) throw fail('UTILISATEUR_INTROUVABLE');
  const firstName = String(body?.first_name ?? u.first_name ?? '').trim();
  const lastName = String(body?.last_name ?? u.last_name ?? '').trim();
  const email = String(body?.email ?? u.email ?? '').trim().toLowerCase();
  const phone = String(body?.phone ?? u.phone ?? '').trim();
  if (!firstName || !lastName || !email || !phone) throw fail('CHAMPS_INVALIDES');
  if (emailTaken.get(email, userId)) throw fail('EMAIL_DEJA_PRIS');
  // Changement réel d'adresse : elle doit être reconfirmée (sinon la règle de blocage des
  // réservations se contournerait en deux clics). Enregistrer le profil sans toucher
  // à l'e-mail ne change rien.
  const emailChanged = email !== String(u.email || '').toLowerCase();
  updateProfileStmt.run({
    id: userId, first_name: firstName, last_name: lastName, email, phone,
    display_name: `${firstName} ${lastName}`,
    company_name: body?.company_name != null ? String(body.company_name).trim() : (u.company_name ?? null),
    vat_number: body?.vat_number != null ? String(body.vat_number).trim() : (u.vat_number ?? null),
    billing_address: body?.billing_address != null ? String(body.billing_address).trim() : (u.billing_address ?? null),
    notify_booking: body?.notify_booking != null ? (body.notify_booking ? 1 : 0) : u.notify_booking,
    notify_marketing: body?.notify_marketing != null ? (body.notify_marketing ? 1 : 0) : u.notify_marketing,
  });
  if (emailChanged) markUnverified(userId);
  return getProfile(userId);
}

/**
 * Complétion du profil après une première inscription via Google OAuth :
 * exige l'adresse de facturation, le téléphone (s'il n'a pas été récupéré)
 * et l'acceptation des CGU, puis marque `profile_completed = 1`.
 *
 * @param {number} userId Utilisateur authentifié.
 * @param {Record<string, unknown>} body Champs soumis depuis la modale.
 * @returns {object} Profil complet après mise à jour.
 */
export function completeOAuthProfile(userId, body) {
  const u = getById.get(userId);
  if (!u) throw fail('UTILISATEUR_INTROUVABLE');
  const firstName = String(body?.first_name || u.first_name || '').trim();
  const lastName = String(body?.last_name || u.last_name || '').trim();
  const phone = String(body?.phone || u.phone || '').trim();
  const billingAddress = String(body?.billing_address || u.billing_address || '').trim();
  const cguAccepted = Boolean(u.cgu_accepted_at) || body?.cgu_accepted === true;
  if (!cguAccepted) throw fail('CGU_NON_ACCEPTEES');
  if (!firstName || !lastName || !phone || !billingAddress) throw fail('CHAMPS_INVALIDES');
  completeProfileStmt.run({
    id: userId,
    first_name: firstName,
    last_name: lastName,
    display_name: `${firstName} ${lastName}`,
    phone,
    billing_address: billingAddress,
    cgu_accepted_at: u.cgu_accepted_at || new Date().toISOString(),
  });
  return getProfile(userId);
}

/**
 * Projection d'un utilisateur destinée au back-office.
 * @param {object} u Ligne `users` complète.
 * @returns {object} Champs exposables (sans empreinte ni secret 2FA).
 */
export function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    display_name: u.display_name,
    first_name: u.first_name,
    last_name: u.last_name,
    phone: u.phone,
    billing_address: u.billing_address || null,
    client_type: u.client_type || 'individual',
    siren: u.siren || null,
    company_name: u.company_name || null,
    vat_number: u.vat_number || null,
    role: u.role,
    must_change_password: !!u.must_change_password,
    email_verified: !!u.email_verified,
    notify_booking: !!u.notify_booking,
    notify_marketing: !!u.notify_marketing,
    subscription_pending_tier: u.subscription_pending_tier || null,
    subscription_pending_at: u.subscription_pending_at || null,
    deletion_requested_at: u.deletion_requested_at || null,
    deletion_scheduled_at: u.deletion_scheduled_at || null,
  };
}

// Suppression définitive d'un compte et de TOUTES ses données liées. Irréversible.
//
// Les clés étrangères sont activées (foreign_keys = ON) sans ON DELETE CASCADE :
// il faut donc nettoyer, dans l'ordre des dépendances, chaque table qui référence
// users(id), sinon le DELETE final échoue (ce qui se traduisait par « Une erreur
// est survenue » dès qu'un membre avait réservé, payé ou utilisé un code promo).
// Les colonnes de traçabilité portées par CET utilisateur sur des lignes d'AUTRES
// (created_by, to_user_id) sont détachées (SET NULL) plutôt que supprimées.
const deleteTx = db.transaction((userId) => {
  // 1. Détacher les références de traçabilité posées par cet utilisateur ailleurs.
  db.prepare(`UPDATE reservation_holds SET created_by = NULL WHERE created_by = ?`).run(userId);
  db.prepare(`UPDATE password_resets SET created_by = NULL WHERE created_by = ?`).run(userId);
  db.prepare(`UPDATE email_log SET to_user_id = NULL WHERE to_user_id = ?`).run(userId);

  // 2. Supprimer les données rattachées, dans l'ordre des dépendances
  //    (promo_code_usages -> reservation_orders / reservations avant les orders).
  db.prepare(`DELETE FROM promo_code_usages WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM reservation_orders WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM reservation_holds WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM claims WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM password_resets WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM email_verifications WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM reservations WHERE user_id = ?`).run(userId);

  // 3. Le compte lui-même (plus aucune ligne ne le référence).
  db.prepare(`DELETE FROM users WHERE id = ?`).run(userId);
});

/**
 * Supprime définitivement un compte et toutes ses données liées
 * (réservations, commandes, verrous, réclamations, sessions…). Irréversible.
 *
 * @param {number} userId Compte à supprimer.
 * @returns {void}
 * @throws {Error} `UTILISATEUR_INTROUVABLE`, `DERNIER_ADMIN` (garde anti-lock-out).
 */
export function deleteUserAccount(userId) {
  const user = getById.get(userId);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  // Garde-fou : ne pas supprimer le dernier administrateur (risque de lock-out).
  if (user.role === 'admin' && countAdmins.get().n <= 1) throw fail('DERNIER_ADMIN');
  deleteTx(userId);
}

const DELETION_GRACE_DAYS = 30;
const setDeletionRequestStmt = db.prepare(
  `UPDATE users SET deletion_requested_at = ?, deletion_scheduled_at = ? WHERE id = ?`
);
const clearDeletionRequestStmt = db.prepare(
  `UPDATE users SET deletion_requested_at = NULL, deletion_scheduled_at = NULL WHERE id = ?`
);
const listExpiredDeletionRequestsStmt = db.prepare(
  `SELECT * FROM users WHERE deletion_scheduled_at IS NOT NULL AND deletion_scheduled_at <= ?`
);

/**
 * Enregistre une demande de suppression de compte avec préavis de 30 jours,
 * verrouille immédiatement le compte et révoque toutes ses sessions actives.
 *
 * @param {number} userId
 * @returns {{ user: object, deletion_requested_at: string, deletion_scheduled_at: string }}
 * @throws {Error} `UTILISATEUR_INTROUVABLE`, `DERNIER_ADMIN`.
 */
export function requestAccountDeletion(userId) {
  const user = getById.get(userId);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  if (user.role === 'admin' && countAdmins.get().n <= 1) throw fail('DERNIER_ADMIN');
  const now = Date.now();
  const requestedAt = new Date(now).toISOString();
  const scheduledAt = new Date(now + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  setDeletionRequestStmt.run(requestedAt, scheduledAt, userId);
  destroyUserSessions(userId);
  return {
    user: publicUser(getById.get(userId)),
    deletion_requested_at: requestedAt,
    deletion_scheduled_at: scheduledAt,
  };
}

/**
 * Annule une demande de suppression en cours et réactive l'accès au compte.
 *
 * @param {number} userId
 * @returns {object} Compte mis à jour.
 * @throws {Error} `UTILISATEUR_INTROUVABLE`.
 */
export function cancelAccountDeletion(userId) {
  const user = getById.get(userId);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');
  clearDeletionRequestStmt.run(userId);
  return publicUser(getById.get(userId));
}

/**
 * Purge définitivement les comptes dont le délai de 30 jours est expiré,
 * puis retire le contact de Brevo et envoie l'e-mail de confirmation (best-effort).
 *
 * @returns {Promise<number>} Nombre de comptes supprimés.
 */
export async function purgeExpiredDeletionRequests() {
  const nowIso = new Date().toISOString();
  const expired = listExpiredDeletionRequestsStmt.all(nowIso);
  let purged = 0;
  for (const user of expired) {
    if (user.role === 'admin' && countAdmins.get().n <= 1) continue;
    try {
      deleteUserAccount(user.id);
      purged += 1;
      await Promise.allSettled([
        deleteContactFromBrevo(user.email),
        sendAccountDeletionConfirmedEmail({ to: user.email, firstName: user.first_name }),
      ]);
    } catch (err) {
      console.warn('[purge-deletion]', err?.message || err);
    }
  }
  return purged;
}

/**
 * Crée un compte depuis le back-office.
 * Le compte reçoit un mot de passe temporaire aléatoire unique et le drapeau
 * `must_change_password = 1` : la valeur communiquée à l'utilisateur n'est
 * jamais stockée en clair et ne reste valable que jusqu'à sa première connexion.
 *
 * @param {Record<string, unknown>} body Champs du formulaire admin.
 * @returns {{user: object, default_password: string, temp_password: string}}
 * @throws {Error} `CHAMPS_INVALIDES`, `EMAIL_DEJA_PRIS`.
 */
export function adminCreateUser(body) {
  const firstName = String(body?.first_name || '').trim();
  const lastName = String(body?.last_name || '').trim();
  const email = String(body?.email || '').trim().toLowerCase();
  const phone = String(body?.phone || '').trim();
  const billingAddress = typeof body?.billing_address === 'string' && body.billing_address.trim()
    ? body.billing_address.trim().slice(0, 300)
    : null;
  const role = body?.role === 'admin' ? 'admin' : 'member';

  if (!firstName || !lastName || !email || !phone) throw fail('CHAMPS_INVALIDES');
  if (emailExists.get(email)) throw fail('EMAIL_DEJA_PRIS');

  const displayName = `${firstName} ${lastName}`;
  const tempPassword = generateRandomPassword();
  const info = insertStmt.run({
    email,
    display_name: displayName,
    first_name: firstName,
    last_name: lastName,
    phone,
    billing_address: billingAddress,
    password_hash: hashPassword(tempPassword),
    role,
  });
  return {
    user: publicUser(getById.get(info.lastInsertRowid)),
    // Renvoyé une seule fois à l'appelant pour communication initiale ; jamais stocké en clair.
    default_password: tempPassword,
    temp_password: tempPassword,
  };
}

/**
 * Normalise un drapeau de notification (booléen ou 0/1) ; conserve la valeur
 * actuelle lorsqu'il est absent (`undefined`) ou hors format attendu.
 *
 * @param {unknown} value Valeur reçue dans le corps de requête.
 * @param {number|boolean} current Valeur actuelle en base.
 * @returns {0|1}
 */
function parseNotifyFlag(value, current) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === 0 || value === 1) return value;
  return current ? 1 : 0;
}

/**
 * Valide et normalise le type de client et le SIREN/SIRET soumis par l'admin.
 *
 * @param {Record<string, unknown>} body
 * @param {object} user Ligne utilisateur existante.
 * @returns {{ clientType: 'individual' | 'company', siren: string | null }}
 */
function parseAdminBillingIdentity(body, user) {
  let clientType = user.client_type || 'individual';
  if (body?.client_type !== undefined) {
    if (body.client_type !== 'individual' && body.client_type !== 'company') {
      throw fail('CHAMPS_INVALIDES');
    }
    clientType = body.client_type;
  }

  let siren = user.siren ?? null;
  if (body?.siren !== undefined) {
    const cleaned = String(body.siren ?? '').replace(/\s+/g, '');
    if (cleaned.length > 0 && !/^\d{9}(\d{5})?$/.test(cleaned)) {
      throw fail('SIREN_INVALIDE');
    }
    siren = cleaned || null;
  }

  return { clientType, siren };
}

/**
 * Édition complète d'un compte par un administrateur, rôle et préférences compris.
 *
 * @param {number} id Compte visé.
 * @param {Record<string, unknown>} body Champs soumis (les absents sont conservés).
 * @returns {object} Compte après mise à jour.
 * @throws {Error} `UTILISATEUR_INTROUVABLE`, `CHAMPS_INVALIDES`, `SIREN_INVALIDE`,
 *         `EMAIL_DEJA_PRIS`, `DERNIER_ADMIN` si l'opération retirerait le dernier administrateur.
 */
export function adminUpdateUser(id, body) {
  const user = getById.get(id);
  if (!user) throw fail('UTILISATEUR_INTROUVABLE');

  const firstName = String(body?.first_name ?? user.first_name ?? '').trim();
  const lastName = String(body?.last_name ?? user.last_name ?? '').trim();
  const email = String(body?.email ?? user.email ?? '').trim().toLowerCase();
  const phone = String(body?.phone ?? user.phone ?? '').trim();
  const billingAddress = body?.billing_address !== undefined
    ? (String(body.billing_address || '').trim().slice(0, 300) || null)
    : (user.billing_address ?? null);
  const { clientType, siren } = parseAdminBillingIdentity(body, user);
  const companyName = body?.company_name !== undefined
    ? (String(body.company_name || '').trim().slice(0, 150) || null)
    : (user.company_name ?? null);
  const vatNumber = body?.vat_number !== undefined
    ? (String(body.vat_number || '').trim().slice(0, 32) || null)
    : (user.vat_number ?? null);
  const role = body?.role === 'admin' ? 'admin' : body?.role === 'member' ? 'member' : user.role;
  const notifyBooking = parseNotifyFlag(body?.notify_booking, user.notify_booking);
  const notifyMarketing = parseNotifyFlag(body?.notify_marketing, user.notify_marketing);

  if (!firstName || !lastName || !email || !phone) throw fail('CHAMPS_INVALIDES');
  if (emailTaken.get(email, id)) throw fail('EMAIL_DEJA_PRIS');
  // Même garde que pour la suppression : rétrograder le dernier administrateur
  // rendrait le back-office définitivement inaccessible (lock-out).
  if (user.role === 'admin' && role !== 'admin' && countAdmins.get().n <= 1) throw fail('DERNIER_ADMIN');

  const displayName = `${firstName} ${lastName}`;
  updateStmt.run({
    id,
    first_name: firstName,
    last_name: lastName,
    email,
    phone,
    billing_address: billingAddress,
    client_type: clientType,
    siren,
    company_name: companyName,
    vat_number: vatNumber,
    role,
    display_name: displayName,
    notify_booking: notifyBooking,
    notify_marketing: notifyMarketing,
  });
  return publicUser(getById.get(id));
}
