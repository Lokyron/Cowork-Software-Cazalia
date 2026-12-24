// Synchronisation des contacts et de la newsletter avec Brevo (logique à deux niveaux).
//
//  1. Niveau 1 (tous les comptes utilisateurs) : chaque utilisateur est créé/mis à
//     jour dans Brevo Contacts (`PRENOM`, `NOM`) et ajouté à la liste contacts
//     globale éventuelle (`brevo.contacts_list_id`).
//  2. Niveau 2 (marketing / `users.notify_marketing`) : si `brevo.newsletter_list_id`
//     est configuré :
//     • opt-in  → inclus dans la liste newsletter ;
//     • opt-out → retiré de la liste newsletter (tout en restant dans Brevo Contacts
//       et `contacts_list_id`).
//
// Tout est BEST-EFFORT : une panne Brevo ne doit jamais faire échouer une
// mise à jour de profil ou une inscription. Les échecs sont journalisés.

import { db } from '../db.js';
import { getBrevo } from './settings.js';
import * as brevo from './brevo.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Synchronise un contact dans Brevo (Contacts + listes selon opt-in et configuration).
 *
 * @param {object} p
 * @param {string} p.email Adresse du contact.
 * @param {boolean} p.subscribed `true` = abonné à la newsletter ; `false` = désinscrit.
 * @param {string} [p.firstName] Prénom (attribut Brevo PRENOM).
 * @param {string} [p.lastName] Nom (attribut Brevo NOM).
 * @param {boolean} [p.includeContactsList=true] Inclut `contacts_list_id` (faux pour une inscription publique seule).
 * @returns {Promise<{synced: boolean, reason?: string}>}
 */
export async function syncContact({ email, subscribed, firstName = '', lastName = '', includeContactsList = true }) {
  const addr = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(addr)) return { synced: false, reason: 'EMAIL_INVALIDE' };
  const { apiKey, newsletterListId, contactsListId, configured } = getBrevo();
  if (!configured) return { synced: false, reason: 'BREVO_NON_CONFIGURE' };

  const listIds = [];
  if (includeContactsList && contactsListId) listIds.push(contactsListId);
  if (subscribed && newsletterListId && !listIds.includes(newsletterListId)) {
    listIds.push(newsletterListId);
  }

  try {
    await brevo.upsertContact({
      apiKey,
      email: addr,
      listIds,
      attributes: { PRENOM: firstName || '', NOM: lastName || '' },
    });
  } catch (err) {
    console.warn(`[newsletter] sync échec (${addr}) : ${err.message}`);
    return { synced: false, reason: err.message };
  }

  if (!subscribed && newsletterListId) {
    try {
      await brevo.removeContactFromList({ apiKey, email: addr, listId: newsletterListId });
    } catch (err) {
      // Brevo renvoie 400/404 si l'on retire un contact qui n'est pas dans la
      // liste (ou inexistant) : ce n'est pas une anomalie pour une désinscription.
      if (err.status !== 400 && err.status !== 404) {
        console.warn(`[newsletter] retrait liste newsletter échec (${addr}) : ${err.message}`);
        return { synced: false, reason: err.message };
      }
    }
  }

  return { synced: true };
}

/**
 * Synchronise un utilisateur d'après son profil courant.
 * Déclenché (sans bloquer) à l'inscription et après une mise à jour de profil.
 *
 * @param {number} userId Utilisateur concerné.
 * @returns {Promise<{synced: boolean, reason?: string}>}
 */
export async function syncUser(userId) {
  const u = db.prepare(
    `SELECT email, first_name, last_name, notify_marketing FROM users WHERE id = ?`
  ).get(userId);
  if (!u) return { synced: false, reason: 'UTILISATEUR_INTROUVABLE' };
  return syncContact({
    email: u.email,
    subscribed: !!u.notify_marketing,
    firstName: u.first_name,
    lastName: u.last_name,
  });
}

/**
 * Resynchronise TOUS les utilisateurs vers Brevo (action admin ponctuelle) :
 * tous sont créés/mis à jour dans Brevo Contacts (et `contacts_list_id` si
 * configuré), puis ajoutés ou retirés de `newsletter_list_id` selon leur opt-in.
 * Séquentiel pour rester sous les limites de l'API.
 *
 * @returns {Promise<{total: number, subscribed: number, ok: number, failed: number, reason?: string}>}
 */
export async function syncAllMembers() {
  const { configured } = getBrevo();
  if (!configured) return { total: 0, subscribed: 0, ok: 0, failed: 0, reason: 'BREVO_NON_CONFIGURE' };
  const rows = db.prepare(
    `SELECT email, first_name, last_name, notify_marketing FROM users`
  ).all();
  let ok = 0; let failed = 0; let subscribed = 0;
  for (const r of rows) {
    if (r.notify_marketing) subscribed += 1;
    // eslint-disable-next-line no-await-in-loop
    const res = await syncContact({
      email: r.email,
      subscribed: !!r.notify_marketing,
      firstName: r.first_name,
      lastName: r.last_name,
    });
    if (res.synced) ok += 1; else failed += 1;
  }
  return { total: rows.length, subscribed, ok, failed };
}

/**
 * Supprime un contact de Brevo (listes + fiche contact) et nettoie la table
 * locale `newsletter_subscribers` lors de la suppression d'un membre.
 * Best-effort : ne lève jamais d'exception.
 *
 * @param {string} email Adresse du contact supprimé.
 * @returns {Promise<{deleted: boolean, reason?: string}>}
 */
export async function deleteContactFromBrevo(email) {
  const addr = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(addr)) return { deleted: false, reason: 'EMAIL_INVALIDE' };

  try {
    db.prepare(`DELETE FROM newsletter_subscribers WHERE LOWER(email) = LOWER(?)`).run(addr);
  } catch (err) {
    console.warn(`[newsletter] suppression locale échec (${addr}) : ${err.message}`);
  }

  let brevoConfig;
  try {
    brevoConfig = getBrevo();
  } catch (err) {
    console.warn(`[newsletter] lecture config Brevo échec (${addr}) : ${err.message}`);
    return { deleted: false, reason: err.message };
  }

  const { apiKey, newsletterListId, contactsListId, configured } = brevoConfig;
  if (!configured) return { deleted: false, reason: 'BREVO_NON_CONFIGURE' };

  const listIds = [];
  if (contactsListId) listIds.push(contactsListId);
  if (newsletterListId && !listIds.includes(newsletterListId)) listIds.push(newsletterListId);

  for (const listId of listIds) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await brevo.removeContactFromList({ apiKey, email: addr, listId });
    } catch (err) {
      if (err.status !== 400 && err.status !== 404) {
        console.warn(`[newsletter] retrait liste ${listId} échec (${addr}) : ${err.message}`);
      }
    }
  }

  try {
    await brevo.deleteContact({ apiKey, email: addr });
    return { deleted: true };
  } catch (err) {
    console.warn(`[newsletter] suppression contact Brevo échec (${addr}) : ${err.message}`);
    return { deleted: false, reason: err.message };
  }
}
