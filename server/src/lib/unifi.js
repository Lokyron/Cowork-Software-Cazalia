// Intégration UniFi (UDM Pro) - génération/révocation d'un voucher Wi-Fi par
// réservation via l'API d'intégration OFFICIELLE (UniFi Network 9.x+).
//
//   Base locale : https://{host}/proxy/network/integration/v1
//   Auth        : en-tête X-API-KEY
//   Endpoints   : GET    /sites
//                 POST   /sites/{siteId}/hotspot/vouchers
//                 GET    /sites/{siteId}/hotspot/vouchers/{id}
//                 DELETE /sites/{siteId}/hotspot/vouchers/{id}
//
// Contraintes de contexte :
//  - Le contrôleur LOCAL présente un certificat AUTO-SIGNÉ : la stratégie TLS est
//    explicite (épinglage d'empreinte, ou désactivation assumée) - cf. unifiHttp.js.
//  - better-sqlite3 est SYNCHRONE : les appels réseau (async) se font APRÈS le commit
//    de la transaction de réservation, puis on met à jour la ligne (best-effort).
//  - L'intégration est DÉGRADABLE : si elle est inactive ou en échec après relances,
//    la réservation reste valide (voucher_code = NULL) ; on journalise l'incident et
//    le worker de rattrapage (codeRecovery.js) réessaiera automatiquement.

import https from 'node:https';
import { config } from '../config.js';
import { db } from '../db.js';
import { securityEvent } from './audit.js';
import { logReservationEvent } from './booking.js';
import { getTlsAgent, parseRetryAfterMs, sanitizeLabel, withRetry } from './unifiHttp.js';

function localAgent() {
  return getTlsAgent({
    insecureTls: config.unifi.insecureTls,
    tlsFingerprint: config.unifi.tlsFingerprint,
    label: 'UniFi',
  });
}

/**
 * Indique si l'intégration UniFi est exploitable (clé + cible configurées).
 * @returns {boolean}
 */
export function isConfigured() {
  return Boolean(config.unifi.apiKey && (config.unifi.consoleId || config.unifi.host));
}

function parseHostPort(rawHost, fallbackPort) {
  const s = String(rawHost || '').trim();
  const idx = s.lastIndexOf(':');
  if (idx > 0 && /^\d+$/.test(s.slice(idx + 1))) {
    return { host: s.slice(0, idx), port: Number(s.slice(idx + 1)) };
  }
  return { host: s, port: fallbackPort };
}

/**
 * Détermine la cible HTTP selon le mode d'accès configuré.
 * Le mode CLOUD prime dès que `UNIFI_CONSOLE_ID` est défini.
 *
 * @returns {{host: string, port: number, basePath: string, secure: boolean}}
 */
function target() {
  if (config.unifi.consoleId) {
    return {
      host: 'api.ui.com',
      port: 443,
      basePath: `/v1/connector/consoles/${encodeURIComponent(config.unifi.consoleId)}/proxy/network/integration/v1`,
      secure: true,
    };
  }
  const { host, port } = parseHostPort(
    config.unifi.host,
    Number(config.unifi.port || process.env.UNIFI_PORT) || 443,
  );
  return { host, port, basePath: '/proxy/network/integration/v1', secure: false };
}

function singleRequest(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const t = target();
    const ag = t.secure ? null : localAgent();
    if (!t.secure && !ag) {
      return reject(new Error(
        'UniFi (mode local) : définir UNIFI_TLS_FINGERPRINT (recommandé) ou UNIFI_INSECURE_TLS=1 ' +
        'pour accepter le certificat auto-signé du contrôleur.'
      ));
    }
    const timeoutMs = t.secure ? 12000 : 8000;
    const payload = body != null ? JSON.stringify(body) : null;
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn(val);
    };

    const req = https.request(
      {
        host: t.host,
        port: t.port,
        path: t.basePath + pathname,
        method,
        ...(t.secure ? {} : { agent: ag }),
        timeout: timeoutMs,
        headers: {
          'X-API-KEY': config.unifi.apiKey,
          Accept: 'application/json',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          const ok = res.statusCode >= 200 && res.statusCode < 300;
          let data = null;
          if (raw) { try { data = JSON.parse(raw); } catch { data = raw; } }
          if (ok) return done(resolve, data);
          if (res.statusCode === 404) _siteId = null;
          const err = new Error(`UniFi ${method} ${pathname} → HTTP ${res.statusCode}`);
          err.status = res.statusCode;
          err.body = data;
          err.retryAfterMs = parseRetryAfterMs(res.headers['retry-after']);
          done(reject, err);
        });
      }
    );

    const onTimeout = () => {
      const err = new Error(`UniFi ${method} ${pathname} → timeout`);
      err.isTimeout = true;
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    };
    const deadline = setTimeout(onTimeout, timeoutMs + 500);
    req.on('error', (err) => done(reject, err));
    req.on('timeout', onTimeout);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Exécute une requête HTTPS vers l'API d'intégration UniFi avec relances
 * automatiques sur pannes réseau ou HTTP transitoires (429 / 5xx).
 *
 * @param {'GET'|'POST'|'DELETE'} method Verbe HTTP.
 * @param {string} pathname Chemin relatif à la base de l'API.
 * @param {object} [body] Charge utile JSON.
 * @returns {Promise<object|string|null>} Réponse désérialisée.
 */
function request(method, pathname, body) {
  const baseDelayMs = Number(process.env.UNIFI_RETRY_DELAY_MS) || 250;
  return withRetry(() => singleRequest(method, pathname, body), {
    maxAttempts: 3,
    baseDelayMs,
  });
}

let _siteId = null;
let _siteIdPromise = null;

/**
 * Résout (et met en cache) l'identifiant technique du site UniFi configuré.
 * Déduplique les appels concurrents en vol.
 *
 * @returns {Promise<string>} UUID du site.
 */
async function resolveSiteId() {
  if (_siteId) return _siteId;
  if (_siteIdPromise) return _siteIdPromise;
  _siteIdPromise = (async () => {
    const r = await request('GET', '/sites');
    const list = Array.isArray(r?.data) ? r.data : Array.isArray(r) ? r : [];
    if (!list.length) throw new Error('UniFi : aucun site retourné par /sites');
    const wanted = String(config.unifi.site || 'default').toLowerCase();
    const match =
      list.find((s) => String(s.internalReference || '').toLowerCase() === wanted) ||
      list.find((s) => String(s.name || '').toLowerCase() === wanted) ||
      list[0];
    if (!match?.id) throw new Error('UniFi : site sans identifiant retourné par /sites');
    _siteId = match.id;
    return _siteId;
  })().finally(() => {
    _siteIdPromise = null;
  });
  return _siteIdPromise;
}

/**
 * Extrait la liste de vouchers d'une réponse, en tolérant les variantes de schéma
 * rencontrées selon la version du contrôleur.
 *
 * @param {unknown} r Réponse brute.
 * @returns {object[]} Vouchers (tableau vide si le schéma est inattendu).
 */
function vouchersOf(r) {
  if (Array.isArray(r?.vouchers)) return r.vouchers;
  if (Array.isArray(r?.data)) return r.data;
  if (Array.isArray(r)) return r;
  if (r && typeof r === 'object' && (r.id || r.code)) return [r];
  return [];
}

/**
 * Crée un voucher Wi-Fi à usage unique et garantit qu'un code lisible non vide
 * est obtenu avant de retourner.
 *
 * @param {{name: string}} params Libellé du voucher côté contrôleur.
 * @returns {Promise<{id: string, code: string, expiresAt?: string, expires_at?: string}>}
 * @throws {Error} Si la réponse du contrôleur est inexploitable ou sans code.
 */
export async function createVoucher({ name }) {
  const siteId = await resolveSiteId();
  const safeSite = encodeURIComponent(siteId);
  const body = {
    count: 1,
    name: sanitizeLabel(name, 'Cazalia', 48),
    timeLimitMinutes: config.unifi.timeLimitMinutes,
  };
  if (config.unifi.guestLimit) body.authorizedGuestLimit = config.unifi.guestLimit; // sinon illimité
  const created = vouchersOf(await request('POST', `/sites/${safeSite}/hotspot/vouchers`, body))[0];
  if (!created?.id) throw new Error('UniFi : réponse de création de voucher inattendue');

  let finalVoucher = created;
  if (!String(created.code ?? '').trim()) {
    // Relecture pour obtenir le code lisible (enveloppe déballée via vouchersOf).
    const fullRaw = await request('GET', `/sites/${safeSite}/hotspot/vouchers/${encodeURIComponent(created.id)}`).catch(() => null);
    const full = vouchersOf(fullRaw)[0];
    if (full && (full.code || full.id)) finalVoucher = full;
  }

  const rawCode = String(finalVoucher?.code ?? '').trim();
  if (!rawCode) {
    throw new Error('UniFi : voucher créé sans code lisible');
  }
  return { ...finalVoucher, code: rawCode };
}

/**
 * Supprime un voucher côté contrôleur.
 *
 * @param {string} id Identifiant du voucher côté UniFi.
 * @returns {Promise<void>}
 */
export async function deleteVoucher(id) {
  const siteId = await resolveSiteId();
  await request('DELETE', `/sites/${encodeURIComponent(siteId)}/hotspot/vouchers/${encodeURIComponent(id)}`);
}

/**
 * Met en forme un code brut UniFi (10 chiffres) en « XXXXX-XXXXX ».
 * @param {unknown} code Code brut.
 * @returns {string} Code formaté, ou la valeur telle quelle si le format diffère.
 */
function formatCode(code) {
  const s = String(code ?? '').trim();
  return /^\d{10}$/.test(s) ? `${s.slice(0, 5)}-${s.slice(5)}` : s;
}

// ── Orchestration liée à la base (best-effort, jamais bloquant) ───────────────

const getResStmt = db.prepare(
  `SELECT r.id, r.user_id, r.status, r.voucher_code, r.voucher_id,
          u.display_name
     FROM reservations r JOIN users u ON u.id = r.user_id
    WHERE r.id = ?`
);
const setVoucherStmt = db.prepare(
  `UPDATE reservations SET voucher_code = ?, voucher_id = ?, voucher_expires_at = ? WHERE id = ?`
);
const clearVoucherIdStmt = db.prepare(`UPDATE reservations SET voucher_id = NULL WHERE id = ?`);

const _inFlightVouchers = new Map();

function safeLogEvent(payload) {
  try { logReservationEvent(payload); } catch { /* hors test / résa supprimée */ }
}

/**
 * Génère si besoin le voucher Wi-Fi d'une réservation et l'enregistre en base.
 * Dédupliqué par réservation (verrou en vol). Fonctionnement DÉGRADABLE :
 * toute erreur après relances est journalisée et absorbée.
 *
 * @param {number} reservationId Réservation concernée.
 * @returns {Promise<string|null>} Code formaté, ou `null` si inactif/en échec.
 */
export async function ensureVoucherForReservation(reservationId) {
  if (!isConfigured()) return null;
  const key = Number(reservationId);
  if (_inFlightVouchers.has(key)) return _inFlightVouchers.get(key);

  const task = (async () => {
    const r = getResStmt.get(key);
    if (!r || r.status !== 'confirmed') return null;
    if (r.voucher_code && String(r.voucher_code).trim()) return r.voucher_code; // déjà généré

    try {
      const clientName = sanitizeLabel(r.display_name, `Utilisateur #${r.user_id}`, 32);
      const v = await createVoucher({ name: `${clientName} - Résa #${r.id}` });
      const code = formatCode(v.code);
      if (!code) throw new Error('UniFi : code voucher vide après formatage');
      const expires = v.expiresAt || v.expires_at || null;
      setVoucherStmt.run(code, String(v.id), expires, r.id);
      safeLogEvent({
        reservationId: r.id,
        eventType: 'voucher_generated',
        details: { voucher_id: String(v.id) },
      });
      return code;
    } catch (err) {
      console.warn(`[unifi] génération voucher résa #${reservationId} échouée :`, err.message);
      securityEvent('unifi_voucher_echec', {
        reservation: key,
        status: err?.status || null,
        code: err?.code || null,
        raison: err?.message || 'inconnue',
      });
      safeLogEvent({
        reservationId: key,
        eventType: 'voucher_failed',
        details: { error: String(err?.message || 'inconnue').slice(0, 200) },
      });
      return null;
    }
  })().finally(() => {
    _inFlightVouchers.delete(key);
  });

  _inFlightVouchers.set(key, task);
  return task;
}

/**
 * Révoque le voucher d'une réservation annulée (best-effort).
 * `voucher_code` est conservé pour l'affichage historique ; `voucher_id` est
 * effacé afin d'éviter une seconde tentative de suppression.
 *
 * @param {number} reservationId Réservation annulée.
 * @returns {Promise<void>} Ne rejette jamais.
 */
export async function revokeVoucherForReservation(reservationId) {
  if (!isConfigured()) return;
  const r = getResStmt.get(reservationId);
  if (!r || !r.voucher_id) return;
  try {
    await deleteVoucher(r.voucher_id);
  } catch (err) {
    console.warn(`[unifi] révocation voucher résa #${reservationId} échouée :`, err.message);
  } finally {
    clearVoucherIdStmt.run(reservationId);
  }
}
