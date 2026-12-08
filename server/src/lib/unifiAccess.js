// Intégration UniFi Access - PIN de porte temporaire par réservation.
//
// Modèle : pour chaque réservation on crée un « visiteur » UniFi Access avec une
// fenêtre de validité = le créneau réservé (+ marges de grâce), on lui génère un
// PIN, et on l'autorise sur la porte. UniFi expire le visiteur à la fin : le PIN
// ne fonctionne que pendant le créneau. À l'annulation, on supprime le visiteur.
//
// API OFFICIELLE UniFi Access (référence constructeur) : serveur LOCAL en
// HTTPS sur le port 12445, base `/api/v1/developer`, authentification
// `Authorization: Bearer <token>` (token créé dans l'app Access, avec les
// périmètres view:space / edit:visitor / view:credential). Certificat
// auto-signé. Enveloppe de réponse : { code: 'SUCCESS', msg, data }.
//
// Best-effort : les appels réseau se font APRÈS le commit de la réservation ; un
// échec après relances n'invalide JAMAIS la réservation - on journalise l'incident
// et le worker de rattrapage (codeRecovery.js) réessaiera automatiquement.

import https from 'node:https';
import { db } from '../db.js';
import { config } from '../config.js';
import { securityEvent } from './audit.js';
import { logReservationEvent } from './booking.js';
import { getTlsAgent, parseRetryAfterMs, sanitizeLabel, withRetry } from './unifiHttp.js';

const BASE_PATH = '/api/v1/developer';

/** L'intégration est active si host + token + porte sont configurés. */
export function isConfigured() {
  const c = config.unifiAccess;
  return Boolean(c.host && c.token && c.door);
}

function agent() {
  const c = config.unifiAccess;
  return getTlsAgent({
    insecureTls: c.insecureTls,
    tlsFingerprint: c.tlsFingerprint,
    label: 'UniFi Access',
  });
}

function singleRequest(method, pathname, body) {
  const c = config.unifiAccess;
  const ag = agent();
  if (!ag) {
    return Promise.reject(new Error(
      'UniFi Access : certificat auto-signé - définir UNIFI_ACCESS_TLS_FINGERPRINT ' +
      '(recommandé) ou UNIFI_ACCESS_INSECURE_TLS=1 pour accepter la console.'
    ));
  }
  const timeoutMs = 8000;
  const payload = body != null ? JSON.stringify(body) : null;
  const options = {
    host: c.host,
    port: c.port,
    path: `${BASE_PATH}${pathname}`,
    method,
    agent: ag,
    timeout: timeoutMs,
    headers: {
      Authorization: `Bearer ${c.token}`,
      accept: 'application/json',
      ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
    },
  };
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn(val);
    };

    const req = https.request(options, (res) => {
      let raw = '';
      res.on('data', (d) => { raw += d; });
      res.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : {}; } catch { /* non-JSON */ }
        const code = json?.code != null ? String(json.code).toUpperCase() : null;
        const codeOk = code === null || code === 'SUCCESS' || code === 'CODE_SUCCESS';
        if (res.statusCode >= 200 && res.statusCode < 300 && codeOk) {
          return done(resolve, json && 'data' in json ? json.data : json);
        }
        if (res.statusCode === 404) _doorId = null;
        const err = new Error(`UniFi Access ${method} ${pathname} → HTTP ${res.statusCode} ${json?.code || ''} ${json?.msg || raw.slice(0, 120)}`);
        err.status = res.statusCode;
        err.retryAfterMs = parseRetryAfterMs(res.headers['retry-after']);
        done(reject, err);
      });
    });

    const onTimeout = () => {
      const err = new Error('UniFi Access : délai dépassé');
      err.isTimeout = true;
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    };
    const deadline = setTimeout(onTimeout, timeoutMs + 500);
    req.on('error', (err) => done(reject, err));
    req.setTimeout(timeoutMs, onTimeout);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Appel JSON à l'API Access (local, port 12445) avec relances automatiques sur
 * pannes réseau ou HTTP transitoires (429 / 5xx).
 * @param {string} method
 * @param {string} pathname Sous `/api/v1/developer` (débute par « / »).
 * @param {object} [body]
 * @returns {Promise<any>}
 */
function request(method, pathname, body) {
  const baseDelayMs = Number(process.env.UNIFI_ACCESS_RETRY_DELAY_MS) || 200;
  return withRetry(() => singleRequest(method, pathname, body), {
    maxAttempts: 3,
    baseDelayMs,
  });
}

// ── Résolution de la porte (par UUID direct ou par nom) ──────────────────────
let _doorId = null;
let _doorIdPromise = null;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Résout (et met en cache) l'identifiant de la porte configurée.
 * Déduplique les appels concurrents en vol.
 * @returns {Promise<string>}
 */
async function resolveDoorId() {
  if (_doorId) return _doorId;
  if (_doorIdPromise) return _doorIdPromise;
  _doorIdPromise = (async () => {
    const want = String(config.unifiAccess.door || '').trim();
    if (UUID_RE.test(want)) { _doorId = want; return _doorId; }
    const doors = await request('GET', '/doors');
    const list = Array.isArray(doors) ? doors : [];
    const wl = want.toLowerCase();
    const match = list.find((d) => (d.name || '').toLowerCase() === wl || (d.full_name || '').toLowerCase() === wl);
    if (!match) throw new Error(`UniFi Access : porte « ${want} » introuvable`);
    _doorId = match.id;
    return _doorId;
  })().finally(() => {
    _doorIdPromise = null;
  });
  return _doorIdPromise;
}

/** Génère un PIN (corps vide, longueur selon le réglage de la console). @returns {Promise<string>} */
async function generatePin() {
  // POST sans corps (doc : `--data ''`). `data` de l'enveloppe = le PIN (string).
  const pin = await request('POST', '/credentials/pin_codes');
  const code = pin && typeof pin === 'object' ? (pin.pin_code || pin.code || pin.data) : pin;
  const clean = String(code ?? '').trim();
  if (!clean) throw new Error('UniFi Access : PIN non généré');
  return clean;
}

/**
 * Crée un visiteur borné à [startEpoch, endEpoch] autorisé sur la porte, lui
 * assigne un PIN généré, et renvoie { visitorId, pin }.
 * En cas d'échec après création du visiteur, supprime le visiteur orphelin (rollback).
 *
 * @param {{firstName:string,lastName:string,startEpoch:number,endEpoch:number}} p
 * @returns {Promise<{visitorId:string, pin:string}>}
 */
export async function createVisitorWithPin({ firstName, lastName, startEpoch, endEpoch }) {
  if (!Number.isFinite(startEpoch) || !Number.isFinite(endEpoch) || endEpoch <= startEpoch) {
    throw new Error('UniFi Access : fenêtre temporelle invalide');
  }
  const doorId = await resolveDoorId();
  const visitor = await request('POST', '/visitors', {
    first_name: sanitizeLabel(firstName, 'Membre', 48),
    last_name: sanitizeLabel(lastName, 'Cazalia', 48),
    start_time: startEpoch,
    end_time: endEpoch,
    visit_reason: 'Others',
    resources: [{ id: doorId, type: 'door' }],
  });
  const visitorId = visitor?.id;
  if (!visitorId) throw new Error('UniFi Access : réponse de création de visiteur inattendue');

  try {
    const pin = await generatePin();
    await request('PUT', `/visitors/${encodeURIComponent(visitorId)}/pin_codes`, { pin_code: pin });
    return { visitorId: String(visitorId), pin };
  } catch (err) {
    await deleteVisitor(visitorId).catch(() => {});
    throw err;
  }
}

/** Supprime un visiteur (révocation du PIN). `is_force` = suppression physique (query). */
export async function deleteVisitor(visitorId) {
  await request('DELETE', `/visitors/${encodeURIComponent(visitorId)}?is_force=true`);
}

// ── Intégration réservation ──────────────────────────────────────────────────
const getResStmt = db.prepare(
  `SELECT r.id, r.user_id, r.status, r.start_at, r.end_at, r.access_pin, r.access_visitor_id,
          u.first_name, u.last_name, u.display_name
     FROM reservations r JOIN users u ON u.id = r.user_id WHERE r.id = ?`
);
const setAccessStmt = db.prepare(
  `UPDATE reservations SET access_pin = ?, access_visitor_id = ?, access_expires_at = ? WHERE id = ?`
);
const clearAccessStmt = db.prepare(
  `UPDATE reservations SET access_pin = NULL, access_visitor_id = NULL, access_expires_at = NULL WHERE id = ?`
);

const toEpoch = (iso) => Math.floor(new Date(iso).getTime() / 1000);
const _inFlightAccess = new Map();

function safeLogEvent(payload) {
  try { logReservationEvent(payload); } catch { /* hors test / résa supprimée */ }
}

/**
 * Génère (si besoin) le PIN de porte d'une réservation et l'enregistre en base.
 * Dédupliqué par réservation (verrou en vol). Best-effort : ne lève jamais.
 * @param {number} reservationId
 * @returns {Promise<string|null>} Le PIN, ou null si indisponible.
 */
export async function ensureAccessPinForReservation(reservationId) {
  if (!isConfigured()) return null;
  const key = Number(reservationId);
  if (_inFlightAccess.has(key)) return _inFlightAccess.get(key);

  const task = (async () => {
    const r = getResStmt.get(key);
    if (!r || r.status !== 'confirmed') return null;
    if (r.access_pin && String(r.access_pin).trim()) return r.access_pin; // déjà généré
    try {
      const c = config.unifiAccess;
      const startEpoch = toEpoch(r.start_at) - c.graceBeforeMin * 60;
      const endEpoch = toEpoch(r.end_at) + c.graceAfterMin * 60;
      const first = r.first_name || (r.display_name || '').split(' ')[0] || 'Membre';
      const last = r.last_name || (r.display_name || '').split(' ').slice(1).join(' ') || 'Cazalia';
      const { visitorId, pin } = await createVisitorWithPin({ firstName: first, lastName: last, startEpoch, endEpoch });
      setAccessStmt.run(pin, visitorId, new Date(endEpoch * 1000).toISOString(), r.id);
      safeLogEvent({
        reservationId: r.id,
        eventType: 'access_pin_generated',
        details: { visitor_id: visitorId },
      });
      return pin;
    } catch (err) {
      console.warn(`[unifi-access] PIN résa #${reservationId} échoué :`, err.message);
      securityEvent('unifi_access_echec', {
        reservation: key,
        status: err?.status || null,
        code: err?.code || null,
        raison: err?.message || 'inconnue',
      });
      safeLogEvent({
        reservationId: key,
        eventType: 'access_pin_failed',
        details: { error: String(err?.message || 'inconnue').slice(0, 200) },
      });
      return null;
    }
  })().finally(() => {
    _inFlightAccess.delete(key);
  });

  _inFlightAccess.set(key, task);
  return task;
}

/**
 * Révoque l'accès (supprime le visiteur) d'une réservation annulée. Best-effort.
 * @param {number} reservationId
 */
export async function revokeAccessForReservation(reservationId) {
  if (!isConfigured()) return;
  const r = getResStmt.get(reservationId);
  if (!r || !r.access_visitor_id) return;
  try {
    await deleteVisitor(r.access_visitor_id);
  } catch (err) {
    console.warn(`[unifi-access] révocation résa #${reservationId} échouée :`, err.message);
  }
  clearAccessStmt.run(reservationId);
}
