// Helpers HTTP/TLS partagés pour les intégrations UniFi (Network & Access) :
//   - Mise en cache des agents TLS (keep-alive sans fuite de sockets)
//   - Politique de retry avec backoff exponentiel + jitter sur pannes transitoires
//   - Assainissement des libellés envoyés aux contrôleurs

import https from 'node:https';

const agentCache = new Map();

/**
 * Retourne un `https.Agent` mis en cache pour un contrôleur à certificat auto-signé,
 * ou `null` si aucune stratégie TLS explicite n'est configurée (CWE-295).
 *
 * @param {{insecureTls?: boolean, tlsFingerprint?: string|null, label?: string}} opts
 * @returns {https.Agent|null}
 */
export function getTlsAgent({ insecureTls = false, tlsFingerprint = null, label = 'UniFi' } = {}) {
  if (!insecureTls && !tlsFingerprint) return null;
  const fp = tlsFingerprint ? String(tlsFingerprint).replace(/:/g, '').toLowerCase() : '';
  const key = `${label}|${Boolean(insecureTls)}|${fp}`;
  const cached = agentCache.get(key);
  if (cached) return cached;

  const opts = { rejectUnauthorized: false, keepAlive: true };
  if (fp) {
    opts.checkServerIdentity = (host, cert) => {
      const seen = String(cert?.fingerprint256 || '').replace(/:/g, '').toLowerCase();
      if (seen !== fp) {
        return new Error(`${label} : empreinte de certificat inattendue pour ${host}`);
      }
      return undefined;
    };
  }
  const ag = new https.Agent(opts);
  agentCache.set(key, ag);
  return ag;
}

const RETRYABLE_NET_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ENOTFOUND', 'ECONNREFUSED', 'ERR_SOCKET_CLOSED',
]);
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

/**
 * Détermine si une erreur réseau ou HTTP mérite une nouvelle tentative.
 * @param {any} err
 * @returns {boolean}
 */
export function isRetryableError(err) {
  if (!err) return false;
  if (err.isTimeout) return true;
  if (err.code && RETRYABLE_NET_CODES.has(String(err.code))) return true;
  if (Number.isInteger(err.status) && RETRYABLE_HTTP_STATUSES.has(err.status)) return true;
  return false;
}

/**
 * Parse l'en-tête `Retry-After` (secondes) en millisecondes, borné à 5 000 ms.
 * @param {string|string[]|undefined} headerVal
 * @returns {number|null}
 */
export function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(5000, Math.round(secs * 1000));
  }
  const dateMs = Date.parse(String(raw));
  if (Number.isFinite(dateMs)) {
    return Math.min(5000, Math.max(0, dateMs - Date.now()));
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exécute `fn()` avec relances automatiques (backoff exponentiel + jitter) sur
 * pannes réseau ou HTTP transitoires (429 / 5xx).
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{maxAttempts?: number, baseDelayMs?: number, shouldRetry?: (err: any) => boolean, onRetry?: (err: any, attempt: number, delayMs: number) => void}} [opts]
 * @returns {Promise<T>}
 */
export async function withRetry(fn, {
  maxAttempts = 3,
  baseDelayMs = 250,
  shouldRetry = isRetryableError,
  onRetry = null,
} = {}) {
  const attempts = Math.max(1, Number(maxAttempts) || 1);
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= attempts || !shouldRetry(err)) throw err;
      const backoff = baseDelayMs * (2 ** (attempt - 1)) + Math.floor(Math.random() * Math.min(120, baseDelayMs));
      const delayMs = Number.isFinite(err?.retryAfterMs) ? err.retryAfterMs : backoff;
      if (onRetry) onRetry(err, attempt, delayMs);
      if (delayMs > 0) await sleep(delayMs);
    }
  }
  throw lastErr;
}

/**
 * Nettoie et tronque un libellé destiné à une API UniFi (retire les caractères
 * de contrôle et borne la longueur).
 *
 * @param {unknown} value
 * @param {string} fallback
 * @param {number} [maxLen=48]
 * @returns {string}
 */
export function sanitizeLabel(value, fallback, maxLen = 48) {
  const cleaned = String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || fallback;
  return base.length > maxLen ? base.slice(0, maxLen).trim() : base;
}
