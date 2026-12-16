// Client HTTP pour l'API tierce Qonto v2 (organisation, clients, devis, factures, pièces jointes).

import { config } from '../config.js';
import { db } from '../db.js';

const QONTO_TIMEOUT_MS = 15_000;

/**
 * Indique si les identifiants Qonto (`login` et `secret`) sont configurés.
 *
 * @returns {boolean}
 */
export function isQontoConfigured() {
  return Boolean(config.qonto?.login && config.qonto?.secret);
}

/**
 * Construit les en-têtes d'authentification Qonto pour les appels API.
 *
 * @returns {Record<string, string>}
 */
function buildAuthHeaders() {
  if (!isQontoConfigured()) {
    const err = new Error('Qonto non configuré');
    err.code = 'QONTO_NON_CONFIGURE';
    err.status = 409;
    throw err;
  }

  const headers = {
    Authorization: `${config.qonto.login}:${config.qonto.secret}`,
    Accept: 'application/json',
  };
  if (config.qonto.stagingToken) {
    headers['X-Qonto-Staging-Token'] = config.qonto.stagingToken;
  }
  return headers;
}

/**
 * Construit une URL Qonto avec paramètres de requête optionnels.
 *
 * @param {string} path
 * @param {Record<string, unknown>} [query]
 * @returns {string}
 */
function buildUrl(path, query) {
  const base = (config.qonto?.baseUrl || 'https://thirdparty.qonto.com/v2').replace(/\/$/, '');
  const url = new URL(`${base}${path.startsWith('/') ? path : `/${path}`}`);
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

/**
 * Extrait un message d'erreur lisible depuis une réponse HTTP Qonto en échec.
 *
 * @param {Response} res
 * @returns {Promise<Error & { status: number, code: string, qontoBody?: unknown }>}
 */
async function buildQontoHttpError(res) {
  let body = null;
  const contentType = res.headers?.get?.('content-type') || '';
  try {
    if (contentType.includes('application/json')) {
      body = await res.json();
    } else {
      const text = await res.text();
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = { message: text };
        }
      }
    }
  } catch {
    body = null;
  }

  const firstError = Array.isArray(body?.errors) ? body.errors[0] : null;
  const detail =
    firstError?.detail ||
    firstError?.message ||
    body?.detail ||
    body?.message ||
    body?.error ||
    `Erreur Qonto HTTP ${res.status}`;

  const err = new Error(String(detail));
  err.status = res.status;
  err.code = firstError?.code || 'QONTO_API_ERROR';
  err.qontoBody = body;
  return err;
}

/**
 * Exécute une requête JSON vers l'API Qonto avec délai d'attente de 15 s.
 *
 * @param {string} method
 * @param {string} path
 * @param {{ query?: Record<string, unknown>, body?: unknown }} [options]
 * @returns {Promise<any>}
 */
async function qontoRequest(method, path, { query, body } = {}) {
  const headers = buildAuthHeaders();
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(QONTO_TIMEOUT_MS),
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const res = await fetch(buildUrl(path, query), init);
  if (!res.ok) {
    throw await buildQontoHttpError(res);
  }

  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Récupère les informations de l'organisation Qonto (dont les comptes bancaires).
 *
 * @returns {Promise<any>}
 */
export async function getOrganization() {
  const data = await qontoRequest('GET', '/organization');
  return data?.organization ?? data;
}

/**
 * Retourne l'IBAN configuré (`QONTO_IBAN`) ou le premier IBAN disponible sur l'organisation.
 *
 * @returns {Promise<string>}
 */
export async function getDefaultIban() {
  if (config.qonto?.iban) return config.qonto.iban;

  const org = await getOrganization();
  const accounts = Array.isArray(org?.bank_accounts) ? org.bank_accounts : [];
  const preferred =
    accounts.find((a) => a?.iban && a?.status === 'active') ||
    accounts.find((a) => a?.iban);

  if (!preferred?.iban) {
    const err = new Error('Aucun IBAN Qonto disponible');
    err.code = 'QONTO_IBAN_INTROUVABLE';
    err.status = 409;
    throw err;
  }
  return preferred.iban;
}

/**
 * Liste les clients Qonto.
 *
 * @param {Record<string, unknown>} [query]
 * @returns {Promise<any>}
 */
export async function listClients(query) {
  return qontoRequest('GET', '/clients', { query });
}

/**
 * Crée un client dans Qonto.
 *
 * @param {Record<string, unknown>} payload
 * @returns {Promise<any>}
 */
export async function createClient(payload) {
  return qontoRequest('POST', '/clients', { body: payload });
}

/**
 * Met à jour un client existant dans Qonto.
 *
 * @param {string} id
 * @param {Record<string, unknown>} payload
 * @returns {Promise<any>}
 */
export async function updateClient(id, payload) {
  return qontoRequest('PATCH', `/clients/${encodeURIComponent(id)}`, { body: payload });
}

/**
 * Découpe une adresse de facturation libre en champs Qonto (`address`, `zip_code`, `city`).
 * Si aucun code postal à 5 chiffres suivi d'une ville n'est détecté, conserve `address` brut.
 *
 * @param {string | null | undefined} rawAddress
 * @returns {{ address?: string, zip_code?: string, city?: string }}
 */
function parseBillingAddress(rawAddress) {
  const trimmed = String(rawAddress || '').trim();
  if (!trimmed) return {};
  const match = trimmed.match(/^(.*?)(?:[,\n]+|\s+)(\d{5})\s+([^\n,]+)$/);
  if (!match) {
    return { address: trimmed };
  }
  const street = match[1].replace(/[,\s]+$/, '').trim();
  const zipCode = match[2];
  const city = match[3].trim();
  const result = { zip_code: zipCode, city };
  if (street) result.address = street;
  return result;
}

/**
 * Extrait prénom et nom depuis `first_name` / `last_name` ou, à défaut, `display_name`.
 *
 * @param {Record<string, any>} u
 * @returns {{ firstName?: string, lastName?: string }}
 */
function extractIndividualNames(u) {
  let firstName = String(u.first_name || '').trim();
  let lastName = String(u.last_name || '').trim();
  if ((!firstName || !lastName) && u.display_name) {
    const parts = String(u.display_name).trim().split(/\s+/).filter(Boolean);
    if (!firstName && parts.length > 0) firstName = parts[0];
    if (!lastName && parts.length > 1) lastName = parts.slice(1).join(' ');
  }
  return {
    ...(firstName ? { firstName } : {}),
    ...(lastName ? { lastName } : {}),
  };
}

/**
 * Construit le payload client Qonto à partir d'un profil utilisateur Cazalia.
 *
 * @param {Record<string, any>} u
 * @returns {Record<string, unknown>}
 */
function buildQontoClientPayload(u) {
  const isCompany = u.client_type ? u.client_type === 'company' : Boolean(u.company_name);
  const payload = {
    kind: isCompany ? 'company' : 'individual',
    email: u.email,
    country_code: 'FR',
    currency: 'EUR',
    locale: 'fr',
  };

  if (isCompany) {
    payload.name = u.company_name || u.display_name || u.email;
    if (u.siren) payload.tax_identification_number = u.siren;
    if (u.vat_number) payload.vat_number = u.vat_number;
  } else {
    const { firstName, lastName } = extractIndividualNames(u);
    if (firstName) payload.first_name = firstName;
    if (lastName) payload.last_name = lastName;
  }

  Object.assign(payload, parseBillingAddress(u.billing_address));
  return payload;
}

/**
 * Crée un client dans Qonto et enregistre son identifiant sur l'utilisateur local.
 *
 * @param {number} userId
 * @param {Record<string, unknown>} payload
 * @returns {Promise<{ synced: boolean, qontoClientId: string | null, action: 'created' }>}
 */
async function createAndStoreQontoClient(userId, payload) {
  const created = await createClient(payload);
  const createdId = created?.client?.id || created?.id || null;
  if (createdId) {
    db.prepare(`UPDATE users SET qonto_client_id = ? WHERE id = ?`).run(createdId, userId);
  }
  return { synced: true, qontoClientId: createdId, action: 'created' };
}

/**
 * Synchronise un membre Cazalia vers Qonto (création ou mise à jour).
 * Best-effort : ne lève jamais d'exception et journalise les échecs via `console.warn`.
 *
 * @param {number} userId
 * @returns {Promise<{ synced: boolean, reason?: string, qontoClientId?: string | null, action?: 'created' | 'updated' }>}
 */
export async function syncUserToQonto(userId) {
  if (!isQontoConfigured()) {
    return { synced: false, reason: 'QONTO_NON_CONFIGURE' };
  }

  try {
    const u = db
      .prepare(
        `SELECT id, email, display_name, first_name, last_name, phone,
                client_type, siren, company_name, vat_number, billing_address, qonto_client_id, role
           FROM users WHERE id = ?`
      )
      .get(userId);

    if (!u) return { synced: false, reason: 'UTILISATEUR_INTROUVABLE' };
    if (u.role !== 'member') return { synced: false, reason: 'NON_MEMBRE' };

    const payload = buildQontoClientPayload(u);

    if (u.qonto_client_id) {
      try {
        await updateClient(u.qonto_client_id, payload);
        return { synced: true, qontoClientId: u.qonto_client_id, action: 'updated' };
      } catch (err) {
        if (err?.status !== 404) throw err;
        // Client supprimé côté Qonto : on le recrée et on met à jour l'identifiant local.
        return await createAndStoreQontoClient(u.id, payload);
      }
    }

    const email = String(u.email || '').trim().toLowerCase();
    const listRes = await listClients(email ? { 'filter[email]': email } : undefined);
    const clients = Array.isArray(listRes?.clients)
      ? listRes.clients
      : Array.isArray(listRes)
        ? listRes
        : [];
    const existing = clients.find(
      (c) => String(c?.email || '').trim().toLowerCase() === email
    );

    if (existing?.id) {
      db.prepare(`UPDATE users SET qonto_client_id = ? WHERE id = ?`).run(existing.id, u.id);
      await updateClient(existing.id, payload);
      return { synced: true, qontoClientId: existing.id, action: 'updated' };
    }

    return await createAndStoreQontoClient(u.id, payload);
  } catch (err) {
    console.warn(`[qonto] sync membre échec (user #${userId}) : ${err.message}`);
    return { synced: false, reason: err.message };
  }
}

/**
 * Resynchronise séquentiellement tous les membres (`role = 'member'`) vers Qonto.
 *
 * @returns {Promise<{ total: number, ok: number, failed: number, reason?: string }>}
 */
export async function syncAllMembersToQonto() {
  if (!isQontoConfigured()) {
    return { total: 0, ok: 0, failed: 0, reason: 'QONTO_NON_CONFIGURE' };
  }

  const rows = db.prepare(`SELECT id FROM users WHERE role = 'member' ORDER BY id`).all();
  let ok = 0;
  let failed = 0;
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const res = await syncUserToQonto(row.id);
    if (res.synced) ok += 1;
    else failed += 1;
  }
  return { total: rows.length, ok, failed };
}

/**
 * Liste les devis clients Qonto.
 *
 * @param {Record<string, unknown>} [query]
 * @returns {Promise<any>}
 */
export async function listQuotes(query) {
  return qontoRequest('GET', '/client_quotes', { query });
}

/**
 * Récupère un devis client Qonto par identifiant.
 *
 * @param {string} id
 * @returns {Promise<any>}
 */
export async function getQuote(id) {
  return qontoRequest('GET', `/client_quotes/${encodeURIComponent(id)}`);
}

/**
 * Crée un devis client dans Qonto.
 *
 * @param {Record<string, unknown>} payload
 * @returns {Promise<any>}
 */
export async function createQuote(payload) {
  return qontoRequest('POST', '/client_quotes', { body: payload });
}

/**
 * Envoie un devis client Qonto par e-mail.
 *
 * @param {string} id
 * @param {Record<string, unknown>} [payload]
 * @returns {Promise<any>}
 */
export async function sendQuote(id, payload = {}) {
  return qontoRequest('POST', `/client_quotes/${encodeURIComponent(id)}/send`, { body: payload });
}

/**
 * Supprime un devis client Qonto (brouillon).
 *
 * @param {string} id
 * @returns {Promise<any>}
 */
export async function deleteQuote(id) {
  return qontoRequest('DELETE', `/client_quotes/${encodeURIComponent(id)}`);
}

/**
 * Liste les factures clients Qonto.
 *
 * @param {Record<string, unknown>} [query]
 * @returns {Promise<any>}
 */
export async function listInvoices(query) {
  return qontoRequest('GET', '/client_invoices', { query });
}

/**
 * Récupère une facture client Qonto par identifiant.
 *
 * @param {string} id
 * @returns {Promise<any>}
 */
export async function getInvoice(id) {
  return qontoRequest('GET', `/client_invoices/${encodeURIComponent(id)}`);
}

/**
 * Crée une facture client (brouillon) dans Qonto.
 *
 * @param {Record<string, unknown>} payload
 * @returns {Promise<any>}
 */
export async function createInvoice(payload) {
  return qontoRequest('POST', '/client_invoices', { body: payload });
}

/**
 * Finalise une facture client brouillon dans Qonto.
 *
 * @param {string} id
 * @returns {Promise<any>}
 */
export async function finalizeInvoice(id) {
  return qontoRequest('POST', `/client_invoices/${encodeURIComponent(id)}/finalize`);
}

/**
 * Envoie une facture client Qonto par e-mail.
 *
 * @param {string} id
 * @param {Record<string, unknown>} [payload]
 * @returns {Promise<any>}
 */
export async function sendInvoiceByEmail(id, payload = {}) {
  return qontoRequest('POST', `/client_invoices/${encodeURIComponent(id)}/send`, { body: payload });
}

/**
 * Télécharge une pièce jointe Qonto (PDF de devis ou facture).
 * L'endpoint `/attachments/:id` renvoie généralement une URL pré-signée (`attachment.url`),
 * ou directement le flux binaire selon la configuration.
 *
 * @param {string} attachmentId
 * @returns {Promise<{ buffer: Buffer, contentType: string, fileName: string }>}
 */
export async function fetchAttachment(attachmentId) {
  const headers = buildAuthHeaders();
  const res = await fetch(buildUrl(`/attachments/${encodeURIComponent(attachmentId)}`), {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(QONTO_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw await buildQontoHttpError(res);
  }

  const contentType = res.headers?.get?.('content-type') || 'application/pdf';
  if (contentType.includes('application/json')) {
    const data = await res.json();
    const attachment = data?.attachment ?? data;
    const downloadUrl = attachment?.url;
    if (!downloadUrl) {
      const err = new Error('URL de pièce jointe Qonto introuvable');
      err.code = 'QONTO_ATTACHMENT_INTROUVABLE';
      err.status = 404;
      throw err;
    }

    // Ne jamais transmettre les identifiants Qonto vers l'URL pré-signée S3.
    const fileRes = await fetch(downloadUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(QONTO_TIMEOUT_MS),
    });
    if (!fileRes.ok) {
      throw await buildQontoHttpError(fileRes);
    }

    const arrayBuf = await fileRes.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      contentType: attachment?.file_content_type || fileRes.headers?.get?.('content-type') || 'application/pdf',
      fileName: attachment?.file_name || `qonto-${attachmentId}.pdf`,
    };
  }

  const arrayBuf = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuf),
    contentType,
    fileName: `qonto-${attachmentId}.pdf`,
  };
}
