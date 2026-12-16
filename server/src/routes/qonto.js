// Routes d'administration pour l'intégration Qonto (clients, devis, factures, PDF).

import { Router } from 'express';
import { config } from '../config.js';
import { db } from '../db.js';
import { parisLocalToUtcIso } from '../lib/time.js';
import { requireAdmin, sendBusinessError } from '../middleware.js';
import {
  isQontoConfigured,
  getOrganization,
  getDefaultIban,
  listClients,
  createClient,
  syncAllMembersToQonto,
  listQuotes,
  createQuote,
  sendQuote,
  deleteQuote,
  listInvoices,
  createInvoice,
  finalizeInvoice,
  sendInvoiceByEmail,
  fetchAttachment,
} from '../lib/qonto.js';

export const qontoRouter = Router();

// Toutes les routes Qonto sont réservées aux administrateurs.
qontoRouter.use(requireAdmin);

/**
 * Traduit une erreur Qonto (ou technique) en réponse HTTP cohérente sans fuite de secret.
 *
 * @param {import('express').Response} res
 * @param {any} err
 */
function handleQontoError(res, err) {
  if (err?.code === 'QONTO_NON_CONFIGURE') {
    return res.status(409).json({ error: 'QONTO_NON_CONFIGURE' });
  }
  if (typeof err?.status === 'number' && err.status >= 400 && err.status < 600) {
    return res.status(err.status).json({
      error: err.code || 'QONTO_API_ERROR',
      ...(err.message ? { message: err.message } : {}),
    });
  }
  return sendBusinessError(res, err, 502);
}

/**
 * Garde vérifiant que Qonto est configuré sur les routes d'action.
 */
function requireQontoConfigured(_req, res, next) {
  if (!isQontoConfigured()) {
    return res.status(409).json({ error: 'QONTO_NON_CONFIGURE' });
  }
  next();
}

/**
 * Nettoie un nom de fichier pour l'en-tête Content-Disposition.
 *
 * @param {string} name
 * @returns {string}
 */
function sanitizeFilename(name) {
  return String(name || 'document.pdf')
    .replace(/[\r\n"\\\/]/g, '_')
    .slice(0, 120);
}

/**
 * Analyse une date civile `YYYY-MM-DD`.
 * Retourne `null` si absente, `undefined` si malformée/invalide, ou `{ y, mo, d }`.
 */
function parseYmdDate(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw).trim());
  if (!match) return undefined;
  const y = Number(match[1]);
  const mo = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return undefined;
  }
  return { y, mo, d };
}

// ── Réservations d'un membre (pour pré-remplir devis / factures) ─────────────

qontoRouter.get('/member-reservations', (req, res) => {
  const userIdRaw = req.query?.user_id !== undefined ? String(req.query.user_id).trim() : '';
  const emailRaw = req.query?.email !== undefined ? String(req.query.email).trim() : '';

  const fromParsed = parseYmdDate(req.query?.from);
  const toParsed = parseYmdDate(req.query?.to);
  if (fromParsed === undefined || toParsed === undefined) {
    return res.status(400).json({ error: 'DATE_INVALIDE' });
  }

  let member = null;
  if (userIdRaw) {
    const uid = Number(userIdRaw);
    if (Number.isInteger(uid) && uid > 0) {
      member = db
        .prepare('SELECT id, display_name, email FROM users WHERE id = ?')
        .get(uid) || null;
    }
  } else if (emailRaw) {
    member = db
      .prepare('SELECT id, display_name, email FROM users WHERE LOWER(email) = LOWER(?)')
      .get(emailRaw) || null;
  }

  if (!member) {
    return res.json({ member: null, reservations: [] });
  }

  const conditions = [`r.user_id = ?`, `r.status != 'cancelled'`];
  const params = [member.id];

  if (fromParsed) {
    conditions.push('r.start_at >= ?');
    params.push(parisLocalToUtcIso(fromParsed.y, fromParsed.mo, fromParsed.d, 0));
  }
  if (toParsed) {
    conditions.push('r.start_at < ?');
    params.push(parisLocalToUtcIso(toParsed.y, toParsed.mo, toParsed.d + 1, 0));
  }

  const reservations = db
    .prepare(
      `SELECT
         r.id,
         r.ref,
         r.space_id,
         s.name AS space_name,
         s.category AS space_category,
         r.start_at,
         r.end_at,
         r.seats,
         r.tarif_type,
         r.price_cents,
         r.paid_cents,
         r.payment_method,
         r.payment_status
       FROM reservations r
       JOIN spaces s ON s.id = r.space_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY r.start_at ASC
       LIMIT 200`
    )
    .all(...params);

  return res.json({
    member: {
      id: member.id,
      display_name: member.display_name,
      email: member.email,
    },
    reservations,
  });
});

// ── Statut de l'intégration ──────────────────────────────────────────────────

qontoRouter.get('/status', async (_req, res) => {
  if (!isQontoConfigured()) {
    return res.json({ configured: false });
  }

  const baseUrl = config.qonto?.baseUrl || '';
  const sandbox = Boolean(
    config.qonto?.stagingToken ||
    baseUrl.includes('sandbox') ||
    baseUrl.includes('staging')
  );

  try {
    const org = await getOrganization();
    const accounts = Array.isArray(org?.bank_accounts) ? org.bank_accounts : [];
    const fallbackIban =
      accounts.find((a) => a?.iban && a?.status === 'active')?.iban ||
      accounts.find((a) => a?.iban)?.iban ||
      null;

    return res.json({
      configured: true,
      organization_name: org?.legal_name || org?.name || org?.slug || null,
      iban: config.qonto?.iban || fallbackIban,
      sandbox,
    });
  } catch (err) {
    return res.json({
      configured: true,
      sandbox,
      error: err?.message || 'QONTO_ERREUR',
    });
  }
});

// Toutes les routes ci-dessous exigent une configuration Qonto active.
qontoRouter.use(requireQontoConfigured);

// ── Clients ──────────────────────────────────────────────────────────────────

qontoRouter.get('/clients', async (req, res) => {
  try {
    const data = await listClients(req.query);
    res.json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.post('/clients', async (req, res) => {
  try {
    const data = await createClient(req.body || {});
    res.status(201).json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.post('/clients/sync', async (_req, res) => {
  try {
    const result = await syncAllMembersToQonto();
    res.json(result);
  } catch (err) {
    handleQontoError(res, err);
  }
});

// ── Devis ────────────────────────────────────────────────────────────────────

qontoRouter.get('/quotes', async (req, res) => {
  try {
    const data = await listQuotes(req.query);
    res.json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.post('/quotes', async (req, res) => {
  try {
    const data = await createQuote(req.body || {});
    res.status(201).json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.post('/quotes/:id/send', async (req, res) => {
  try {
    const data = await sendQuote(req.params.id, req.body || {});
    res.json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.delete('/quotes/:id', async (req, res) => {
  try {
    const data = await deleteQuote(req.params.id);
    res.json(data ?? { ok: true });
  } catch (err) {
    handleQontoError(res, err);
  }
});

// ── Factures ─────────────────────────────────────────────────────────────────

qontoRouter.get('/invoices', async (req, res) => {
  try {
    const data = await listInvoices(req.query);
    res.json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.post('/invoices', async (req, res) => {
  try {
    const payload = { ...(req.body || {}) };
    if (!payload.payment_methods?.iban) {
      const iban = await getDefaultIban();
      payload.payment_methods = { ...(payload.payment_methods || {}), iban };
    }
    const data = await createInvoice(payload);
    res.status(201).json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.post('/invoices/:id/finalize', async (req, res) => {
  try {
    const data = await finalizeInvoice(req.params.id);
    res.json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

qontoRouter.post('/invoices/:id/send', async (req, res) => {
  try {
    const data = await sendInvoiceByEmail(req.params.id, req.body || {});
    res.json(data);
  } catch (err) {
    handleQontoError(res, err);
  }
});

// ── Proxy PDF sécurisé ───────────────────────────────────────────────────────

qontoRouter.get('/attachments/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
  }

  try {
    const { buffer, contentType, fileName } = await fetchAttachment(id);
    const safeContentType = contentType === 'application/pdf' ? 'application/pdf' : 'application/octet-stream';
    res.setHeader('Content-Type', safeContentType);
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeFilename(fileName)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buffer);
  } catch (err) {
    handleQontoError(res, err);
  }
});
