import crypto from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { fail } from './errors.js';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';
const GOOGLE_PEOPLE_PHONE_ENDPOINT = 'https://people.googleapis.com/v1/people/me?personFields=phoneNumbers';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

const findByGoogleSub = db.prepare(`SELECT * FROM users WHERE google_sub = ?`);
const findByEmail = db.prepare(`SELECT * FROM users WHERE lower(email) = lower(?)`);
const countUsers = db.prepare(`SELECT COUNT(*) AS n FROM users`);
const linkGoogleAccount = db.prepare(
  `UPDATE users SET
     google_sub     = @google_sub,
     email_verified = 1,
     first_name     = COALESCE(NULLIF(first_name, ''), @first_name),
     last_name      = COALESCE(NULLIF(last_name, ''), @last_name),
     phone          = COALESCE(NULLIF(phone, ''), @phone),
     display_name   = CASE WHEN display_name = '' OR display_name IS NULL THEN @display_name ELSE display_name END
   WHERE id = @id`
);
const insertGoogleUser = db.prepare(
  `INSERT INTO users (
     email, display_name, first_name, last_name, phone, password_hash,
     role, email_verified, google_sub, profile_completed
   ) VALUES (
     @email, @display_name, @first_name, @last_name, @phone, '!oauth',
     @role, 1, @google_sub, 0
   )`
);
const findById = db.prepare(`SELECT * FROM users WHERE id = ?`);

/**
 * Indique si les identifiants Google OAuth sont configurés côté serveur.
 * @returns {boolean}
 */
export function isGoogleOAuthEnabled() {
  return Boolean(config.googleOAuth?.clientId && config.googleOAuth?.clientSecret);
}

/**
 * Détermine l'URL de callback enregistrée auprès de Google Cloud Console.
 * @param {import('express').Request} req
 * @returns {string}
 */
export function resolveGoogleRedirectUri(req) {
  if (config.googleOAuth?.redirectUri) return config.googleOAuth.redirectUri;
  const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
  return `${base.replace(/\/+$/, '')}/api/auth/google/callback`;
}

/**
 * Génère une paire PKCE (`code_verifier` + `code_challenge` S256).
 * @returns {{ state: string, codeVerifier: string, codeChallenge: string }}
 */
export function generateOAuthSecrets() {
  const state = crypto.randomBytes(24).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { state, codeVerifier, codeChallenge };
}

function signPayload(b64) {
  return crypto.createHmac('sha256', config.appSecret).update(b64).digest('base64url');
}

/**
 * Signe l'état OAuth pour le stocker dans un cookie `httpOnly` court (anti-CSRF).
 * @param {{ state: string, codeVerifier: string, redirectTo: string }} payload
 * @returns {string}
 */
export function createOAuthStateToken({ state, codeVerifier, redirectTo }) {
  const body = Buffer.from(JSON.stringify({
    state,
    codeVerifier,
    redirectTo,
    exp: Date.now() + OAUTH_STATE_TTL_MS,
  })).toString('base64url');
  return `${body}.${signPayload(body)}`;
}

/**
 * Vérifie et décode le jeton d'état OAuth stocké en cookie.
 * @param {string | undefined} token
 * @returns {{ state: string, codeVerifier: string, redirectTo: string } | null}
 */
export function verifyOAuthStateToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = signPayload(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.state !== 'string' || typeof parsed.codeVerifier !== 'string') return null;
    if (!Number.isFinite(parsed.exp) || parsed.exp < Date.now()) return null;
    return {
      state: parsed.state,
      codeVerifier: parsed.codeVerifier,
      redirectTo: typeof parsed.redirectTo === 'string' && parsed.redirectTo.startsWith('/') && !parsed.redirectTo.startsWith('//')
        ? parsed.redirectTo
        : '/mon-espace',
    };
  } catch {
    return null;
  }
}

/**
 * Construit l'URL d'autorisation Google OAuth 2.0.
 * @param {{ redirectUri: string, state: string, codeChallenge: string }} params
 * @returns {string}
 */
export function buildGoogleAuthUrl({ redirectUri, state, codeChallenge }) {
  const scopes = ['openid', 'email', 'profile'];
  if (config.googleOAuth?.requestPhone) {
    scopes.push('https://www.googleapis.com/auth/user.phonenumbers.read');
  }
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('client_id', config.googleOAuth.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

/**
 * Échange le code d'autorisation Google contre un `access_token`.
 * @param {{ code: string, codeVerifier: string, redirectUri: string }} params
 * @returns {Promise<{ access_token: string }>}
 */
export async function exchangeGoogleCode({ code, codeVerifier, redirectUri }) {
  const body = new URLSearchParams({
    code,
    client_id: config.googleOAuth.clientId,
    client_secret: config.googleOAuth.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });
  const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw fail('GOOGLE_OAUTH_INVALIDE');
  const data = await res.json();
  if (!data?.access_token) throw fail('GOOGLE_OAUTH_INVALIDE');
  return data;
}

/**
 * Récupère le profil OIDC standard (`sub`, `email`, `given_name`, `family_name`, `name`).
 * @param {string} accessToken
 */
export async function fetchGoogleUserInfo(accessToken) {
  const res = await fetch(GOOGLE_USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw fail('GOOGLE_OAUTH_INVALIDE');
  const data = await res.json();
  if (!data?.sub || !data?.email) throw fail('GOOGLE_OAUTH_INVALIDE');
  return data;
}

/**
 * Tente de récupérer le numéro de téléphone principal via l'API Google People (best-effort).
 * Retourne `null` si le scope n'est pas activé ou si l'utilisateur n'a pas de numéro partagé.
 * @param {string} accessToken
 * @returns {Promise<string | null>}
 */
export async function fetchGooglePhone(accessToken) {
  if (!config.googleOAuth?.requestPhone || !accessToken) return null;
  try {
    const res = await fetch(GOOGLE_PEOPLE_PHONE_ENDPOINT, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data?.phoneNumbers) ? data.phoneNumbers : [];
    const primary = list.find((p) => p?.metadata?.primary && p?.value) || list.find((p) => p?.value);
    return primary?.value ? String(primary.value).trim() : null;
  } catch {
    return null;
  }
}

/**
 * Retrouve, lie ou crée le compte utilisateur correspondant au profil Google.
 * Un nouveau compte démarre avec `profile_completed = 0` afin que l'interface
 * ouvre la modale de complétion (adresse de facturation, téléphone, CGU).
 *
 * @param {{ sub: string, email: string, emailVerified: boolean, firstName?: string, lastName?: string, displayName?: string, phone?: string | null }} profile
 * @returns {{ user: object, isNew: boolean }}
 */
export function upsertGoogleUser({ sub, email, emailVerified, firstName, lastName, displayName, phone }) {
  if (!emailVerified) throw fail('EMAIL_NON_VERIFIE');
  const cleanEmail = String(email).trim().toLowerCase();
  const cleanFirst = String(firstName || '').trim();
  const cleanLast = String(lastName || '').trim();
  const cleanPhone = phone ? String(phone).trim() : null;
  const fallbackName = [cleanFirst, cleanLast].filter(Boolean).join(' ')
    || String(displayName || '').trim()
    || cleanEmail.split('@')[0];

  const existingBySub = findByGoogleSub.get(sub);
  if (existingBySub) {
    return { user: existingBySub, isNew: false };
  }

  const existingByEmail = findByEmail.get(cleanEmail);
  if (existingByEmail) {
    linkGoogleAccount.run({
      id: existingByEmail.id,
      google_sub: sub,
      first_name: cleanFirst || null,
      last_name: cleanLast || null,
      phone: cleanPhone,
      display_name: fallbackName,
    });
    return { user: findById.get(existingByEmail.id), isNew: false };
  }

  const isFirst = countUsers.get().n === 0;
  const info = insertGoogleUser.run({
    email: cleanEmail,
    display_name: fallbackName,
    first_name: cleanFirst || null,
    last_name: cleanLast || null,
    phone: cleanPhone,
    role: isFirst ? 'admin' : 'member',
    google_sub: sub,
  });
  return { user: findById.get(info.lastInsertRowid), isNew: true };
}
