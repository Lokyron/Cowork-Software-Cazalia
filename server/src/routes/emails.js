// Administration du module e-mail : choix du fournisseur (SMTP ou Brevo) et de
// ses secrets, plafond quotidien, webhook de délivrabilité, consignes, éditeur
// de templates, prévisualisation, envoi manuel (ciblé) et journal des envois.

import { Router } from 'express';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAdmin, sendBusinessError } from '../middleware.js';
import {
  getSmtpPublic, setSmtp, getArrival, setArrival,
  getMail, setMail, getBrevo, getBrevoPublic, setBrevo, rotateBrevoWebhookToken,
} from '../lib/settings.js';
import { TEMPLATE_VARIABLES } from '../lib/emailTemplates.js';
import { CAMPAIGN_KINDS, normalizeCampaignKind, normalizeBlocks, renderBlocksToHtml } from '../lib/emailBlocks.js';
import { renderTemplate, renderRaw, sendTest, sendToUser, sendMail, getQuota, footerVariant } from '../lib/mailer.js';
import { declareWebhook } from '../lib/brevo.js';
import { syncAllMembers } from '../lib/newsletter.js';

// Plafond de `offset` : bien en deçà de 2^53, de sorte que la valeur reste liable en SQLite.
const MAX_LOG_OFFSET = 1_000_000_000;

export const emailsRouter = Router();

// Routeur entièrement réservé aux administrateurs : il donne accès aux réglages
// SMTP et à l'envoi de masse. Le contrôle est posé au niveau du routeur pour
// qu'aucune route ajoutée ensuite ne puisse rester ouverte par oubli.
emailsRouter.use(requireAdmin);

const baseUrl = () => (config.publicBaseUrl || 'https://cazalia.fr').replace(/\/$/, '');

/**
 * Jeu de variables factices pour la prévisualisation d'un gabarit.
 * Aucune donnée réelle de membre n'est utilisée : prévisualiser un e-mail ne
 * doit pas exposer les coordonnées d'un client.
 *
 * @returns {Record<string, unknown>} Variables d'exemple.
 */
function sampleVars() {
  const a = getArrival();
  return {
    ref: 'CAZ-2026-00142',
    client_name: 'Marie Dupont', first_name: 'Marie', space_name: 'Salle Focus',
    booking_date: 'lun. 14 oct. 2026', booking_time: '09:00 - 12:00',
    price: '20,00 €', credits_cost: '20,00 €',
    wifi_voucher: '12345-67890', wifi_ssid: a.wifi_ssid, arrival_instructions: a.instructions,
    refund_info: 'Votre annulation est dans les délais : un remboursement de 20,00 € vous sera effectué sous quelques jours.',
    calendar_url: 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=Cazalia',
    reset_link: `${baseUrl()}/reset-password?token=exemple`, dashboard_url: `${baseUrl()}/mon-espace`,
    site_name: 'Cazalia',
  };
}

// ── Réglages (fournisseur + consignes) ───────────────────────────────────────
/** Vue des réglages d'envoi, telle que renvoyée à l'interface (sans secret). */
function mailSettings() {
  const m = getMail();
  return { provider: m.provider, daily_limit: m.dailyLimit, marketing_reserve: m.marketingReserve };
}

/**
 * GET /api/admin/email/settings - fournisseur, secrets (présence seulement),
 * quota du jour, réglages SMTP et consignes d'arrivée.
 *
 * Aucun secret ne sort : ni le mot de passe SMTP ni la clé d'API Brevo ne sont
 * renvoyés - seuls des booléens `has_pass` / `has_api_key` en signalent
 * l'existence (CWE-200).
 *
 * @returns 200 `{mail, smtp, brevo, quota, arrival, variables}`
 */
emailsRouter.get('/settings', (_req, res) => {
  res.json({
    mail: mailSettings(),
    smtp: getSmtpPublic(),
    brevo: getBrevoPublic(),
    quota: getQuota(),
    arrival: getArrival(),
    variables: TEMPLATE_VARIABLES,
    beta: {
      enabled: config.emailBeta.enabled,
      max_recipients: config.emailBeta.maxRecipients,
      has_allowlist: config.emailBeta.allowlist.length > 0,
      allowlist_count: config.emailBeta.allowlist.length,
    },
  });
});

/**
 * PUT /api/admin/email/settings - met à jour fournisseur, SMTP, Brevo et/ou
 * consignes d'arrivée.
 *
 * Les secrets soumis sont chiffrés au repos (AES-256-GCM) avant stockage ; un
 * champ vide conserve le secret existant (l'interface ne l'a jamais reçu, elle
 * ne peut donc pas le renvoyer).
 *
 * @returns 200 `{ok, mail, smtp, brevo, quota, arrival}`
 */
emailsRouter.put('/settings', (req, res) => {
  try {
    const b = req.body || {};
    if (b.mail) setMail(b.mail);
    if (b.smtp) setSmtp(b.smtp);
    if (b.brevo) setBrevo(b.brevo);
    if (b.arrival) setArrival(b.arrival);
    res.json({
      ok: true,
      mail: mailSettings(), smtp: getSmtpPublic(), brevo: getBrevoPublic(),
      quota: getQuota(), arrival: getArrival(),
    });
  } catch (err) { sendBusinessError(res, err); }
});

/**
 * POST /api/admin/email/test - envoie un message de test.
 * Le destinataire est FORCÉ à l'adresse de l'administrateur connecté : la route
 * ne peut pas servir de relais pour envoyer un message arbitraire à un tiers.
 *
 * @returns 200 `{ok, sent, reason?, to}`
 */
emailsRouter.post('/test', async (req, res) => {
  const r = await sendTest(req.user.email);
  res.json({ ok: r.sent, ...r, to: req.user.email });
});

/**
 * POST /api/admin/email/brevo/webhook - (re)génère le jeton du webhook de
 * délivrabilité et tente de le déclarer chez Brevo.
 *
 * L'URL complète, jeton inclus, n'est renvoyée QU'ICI et une seule fois :
 * ensuite, seule l'existence du jeton est consultable. Régénérer invalide
 * immédiatement l'URL précédente.
 *
 * La déclaration automatique échoue si l'URL publique n'est pas joignable
 * depuis Internet (déploiement local, `PUBLIC_BASE_URL` non défini) : l'URL est
 * alors renvoyée avec un avertissement, à recopier à la main dans Brevo.
 *
 * @returns 200 `{ok, url, declared, warning?}` · 400 `BREVO_NON_CONFIGURE`
 */
emailsRouter.post('/brevo/webhook', async (req, res) => {
  try {
    const { apiKey } = getBrevo();
    if (!apiKey) return res.status(400).json({ error: 'BREVO_NON_CONFIGURE' });

    const token = rotateBrevoWebhookToken();
    const url = `${baseUrl()}/api/webhooks/brevo/${token}`;
    // Une URL locale ou laissée au gabarit d'exemple ne sera jamais appelée par
    // Brevo : on le dit tout de suite plutôt que de laisser croire au succès.
    const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    const unreachable = !host || host === 'localhost' || host.endsWith('.local')
      || host.endsWith('example.com') || /^\d+\.\d+\.\d+\.\d+$/.test(host);

    if (unreachable) {
      return res.json({ ok: true, url, declared: false, warning: 'URL_NON_PUBLIQUE' });
    }
    try {
      const r = await declareWebhook({ apiKey, url });
      return res.json({ ok: true, url, declared: true, webhook_id: r.id });
    } catch (err) {
      return res.json({ ok: true, url, declared: false, warning: 'DECLARATION_ECHOUEE', error: err.message });
    }
  } catch (err) { sendBusinessError(res, err); }
});

/**
 * POST /api/admin/email/newsletter/sync - resynchronise tous les utilisateurs vers
 * Brevo Contacts (et les listes contacts / newsletter selon leur opt-in).
 *
 * @returns 200 `{ok, total, subscribed, synced, failed}` · 400 `BREVO_NON_CONFIGURE`
 */
emailsRouter.post('/newsletter/sync', async (_req, res) => {
  try {
    const r = await syncAllMembers();
    if (r.reason === 'BREVO_NON_CONFIGURE' || r.reason === 'NEWSLETTER_NON_CONFIGUREE') {
      return res.status(400).json({ error: r.reason });
    }
    res.json({ ok: true, total: r.total, subscribed: r.subscribed, synced: r.ok, failed: r.failed });
  } catch (err) { sendBusinessError(res, err); }
});

// ── Templates ────────────────────────────────────────────────────────────────
/**
 * GET /api/admin/email/templates - liste des gabarits (sans le corps HTML).
 * @returns 200 `{templates}`
 */
emailsRouter.get('/templates', (_req, res) => {
  res.json({ templates: db.prepare(`SELECT code, label, subject, updated_at FROM email_templates ORDER BY label`).all() });
});

/**
 * GET /api/admin/email/templates/:code - gabarit complet.
 * @returns 200 `{template}` · 404 `TEMPLATE_INTROUVABLE`
 */
emailsRouter.get('/templates/:code', (req, res) => {
  const t = db.prepare(`SELECT * FROM email_templates WHERE code = ?`).get(req.params.code);
  if (!t) return res.status(404).json({ error: 'TEMPLATE_INTROUVABLE' });
  res.json({ template: t });
});

/**
 * PUT /api/admin/email/templates/:code - met à jour un gabarit existant.
 *
 * Le corps HTML est enregistré tel quel : le gabarit est un contenu de
 * CONFIANCE, rédigé par l'administrateur. Les variables qui y sont interpolées,
 * elles, sont systématiquement échappées à l'envoi (`lib/mailer.js`). Seuls les
 * codes déjà existants sont acceptés : on ne peut pas créer de gabarit arbitraire.
 *
 * @returns 200 `{ok:true}` · 400 `CHAMPS_INVALIDES` · 404 `TEMPLATE_INTROUVABLE`
 */
emailsRouter.put('/templates/:code', (req, res) => {
  const t = db.prepare(`SELECT code FROM email_templates WHERE code = ?`).get(req.params.code);
  if (!t) return res.status(404).json({ error: 'TEMPLATE_INTROUVABLE' });
  const subject = String(req.body?.subject ?? '').trim();
  const bodyHtml = String(req.body?.body_html ?? '');
  if (!subject || !bodyHtml) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
  db.prepare(`UPDATE email_templates SET subject = ?, body_html = ?, updated_at = datetime('now') WHERE code = ?`)
    .run(subject, bodyHtml, req.params.code);
  res.json({ ok: true });
});

/**
 * POST /api/admin/email/preview - rend un gabarit avec des variables factices.
 * Aucun envoi n'est déclenché.
 *
 * @returns 200 `{subject, html}` · 404 `TEMPLATE_INTROUVABLE`
 */
emailsRouter.post('/preview', (req, res) => {
  const vars = sampleVars();
  const b = req.body || {};
  const preheader = String(b.preheader ?? '').trim().slice(0, 200);
  const emailType = normalizeCampaignKind(b.email_type || b.kind);
  const marketing = emailType !== 'important';
  let rendered;
  if (b.code) {
    rendered = renderTemplate(b.code, vars, { marketing });
  } else {
    const bodyHtml = Array.isArray(b.blocks)
      ? renderBlocksToHtml(b.blocks, { baseUrl: baseUrl() })
      : (b.body_html || '');
    rendered = renderRaw(b.subject || '', bodyHtml, vars, {
      footer: marketing ? footerVariant('manual', true) : 'account',
      preheader,
    });
  }
  if (!rendered) return res.status(404).json({ error: 'TEMPLATE_INTROUVABLE' });
  res.json(rendered);
});

/**
 * POST /api/admin/email/send-test - envoie un aperçu réel du brouillon ou
 * message en cours vers l'adresse de l'administrateur connecté, avec le préfixe `[TEST]`.
 * Le destinataire est FORCÉ à `req.user.email`.
 *
 * @returns 200 `{ok, sent, reason?, error?, to}` · 400 `CONTENU_REQUIS`
 */
emailsRouter.post('/send-test', async (req, res) => {
  try {
    const b = req.body || {};
    const preheader = String(b.preheader ?? '').trim().slice(0, 200);
    const emailType = normalizeCampaignKind(b.email_type || b.kind);
    const marketing = emailType !== 'important';
    const vars = {
      ...sampleVars(),
      client_name: req.user.display_name || 'Gestionnaire',
      first_name: req.user.first_name || req.user.display_name || 'Gestionnaire',
    };
    let rendered;
    if (b.code) {
      rendered = renderTemplate(b.code, vars, { marketing });
      if (!rendered) return res.status(404).json({ error: 'TEMPLATE_INTROUVABLE' });
    } else {
      const subjectRaw = String(b.subject ?? '').trim();
      const bodyHtml = Array.isArray(b.blocks)
        ? renderBlocksToHtml(b.blocks, { baseUrl: baseUrl() })
        : String(b.body_html ?? '');
      if (!subjectRaw || !bodyHtml) return res.status(400).json({ error: 'CONTENU_REQUIS' });
      rendered = renderRaw(subjectRaw, bodyHtml, vars, {
        footer: marketing ? footerVariant('manual', true) : 'account',
        preheader,
      });
    }
    const testSubject = rendered.subject.startsWith('[TEST]')
      ? rendered.subject
      : `[TEST] ${rendered.subject}`;
    const r = await sendMail({
      to: req.user.email,
      toUserId: req.user.id,
      subject: testSubject,
      html: rendered.html,
      templateCode: 'campaign_test',
      marketing: false,
    });
    res.json({ ok: r.sent, ...r, to: req.user.email });
  } catch (err) { sendBusinessError(res, err); }
});

// ── Campagnes / Brouillons (éditeur guidé) ───────────────────────────────────
function formatCampaignRow(row) {
  if (!row) return null;
  let blocks = [];
  let target = {};
  try { blocks = JSON.parse(row.blocks_json || '[]'); } catch { blocks = []; }
  try { target = JSON.parse(row.target_json || '{}'); } catch { target = {}; }
  return {
    id: row.id,
    title: row.title,
    kind: normalizeCampaignKind(row.kind),
    subject: row.subject,
    preheader: row.preheader,
    blocks: normalizeBlocks(blocks),
    target,
    status: row.status,
    last_sent_at: row.last_sent_at,
    last_sent_count: Number(row.last_sent_count) || 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

emailsRouter.get('/campaigns', (_req, res) => {
  const rows = db.prepare(`SELECT * FROM email_campaigns ORDER BY updated_at DESC, id DESC`).all();
  res.json({ campaigns: rows.map(formatCampaignRow) });
});

emailsRouter.post('/campaigns', (req, res) => {
  try {
    const b = req.body || {};
    const title = String(b.title ?? '').trim().slice(0, 120);
    if (!title) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    const kind = normalizeCampaignKind(b.kind);
    const subject = String(b.subject ?? '').trim().slice(0, 200);
    const preheader = String(b.preheader ?? '').trim().slice(0, 200);
    const blocks = normalizeBlocks(b.blocks);
    const target = b.target && typeof b.target === 'object' ? b.target : { newsletter_subscribers: true };
    const info = db.prepare(
      `INSERT INTO email_campaigns (title, kind, subject, preheader, blocks_json, target_json, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(title, kind, subject, preheader, JSON.stringify(blocks), JSON.stringify(target), req.user.id);
    const created = db.prepare(`SELECT * FROM email_campaigns WHERE id = ?`).get(info.lastInsertRowid);
    res.status(201).json({ campaign: formatCampaignRow(created) });
  } catch (err) { sendBusinessError(res, err); }
});

emailsRouter.put('/campaigns/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    const cur = db.prepare(`SELECT * FROM email_campaigns WHERE id = ?`).get(id);
    if (!cur) return res.status(404).json({ error: 'CAMPAGNE_INTROUVABLE' });
    const b = req.body || {};
    const title = b.title !== undefined ? String(b.title ?? '').trim().slice(0, 120) : cur.title;
    if (!title) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    const kind = b.kind !== undefined ? normalizeCampaignKind(b.kind) : normalizeCampaignKind(cur.kind);
    const subject = b.subject !== undefined ? String(b.subject ?? '').trim().slice(0, 200) : cur.subject;
    const preheader = b.preheader !== undefined ? String(b.preheader ?? '').trim().slice(0, 200) : cur.preheader;
    const blocksJson = b.blocks !== undefined ? JSON.stringify(normalizeBlocks(b.blocks)) : cur.blocks_json;
    const targetJson = b.target !== undefined && typeof b.target === 'object' ? JSON.stringify(b.target) : cur.target_json;
    db.prepare(
      `UPDATE email_campaigns
          SET title = ?, kind = ?, subject = ?, preheader = ?, blocks_json = ?, target_json = ?, updated_at = datetime('now')
        WHERE id = ?`
    ).run(title, kind, subject, preheader, blocksJson, targetJson, id);
    const updated = db.prepare(`SELECT * FROM email_campaigns WHERE id = ?`).get(id);
    res.json({ campaign: formatCampaignRow(updated) });
  } catch (err) { sendBusinessError(res, err); }
});

emailsRouter.post('/campaigns/:id/duplicate', (req, res) => {
  try {
    const id = Number(req.params.id);
    const cur = db.prepare(`SELECT * FROM email_campaigns WHERE id = ?`).get(id);
    if (!cur) return res.status(404).json({ error: 'CAMPAGNE_INTROUVABLE' });
    const copyTitle = `${cur.title} (copie)`.slice(0, 120);
    const info = db.prepare(
      `INSERT INTO email_campaigns (title, kind, subject, preheader, blocks_json, target_json, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`
    ).run(copyTitle, cur.kind, cur.subject, cur.preheader, cur.blocks_json, cur.target_json, req.user.id);
    const created = db.prepare(`SELECT * FROM email_campaigns WHERE id = ?`).get(info.lastInsertRowid);
    res.status(201).json({ campaign: formatCampaignRow(created) });
  } catch (err) { sendBusinessError(res, err); }
});

emailsRouter.delete('/campaigns/:id', (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare(`DELETE FROM email_campaigns WHERE id = ?`).run(id);
  if (!info.changes) return res.status(404).json({ error: 'CAMPAGNE_INTROUVABLE' });
  res.json({ ok: true });
});

// ── Résolution d'audience & garde-fous bêta ──────────────────────────────────
const VALID_SUBSCRIPTION_TIERS = new Set(['ESSENTIEL', 'CONFORT', 'PREMIUM']);

function isBetaAllowedEmail(email) {
  const list = config.emailBeta.allowlist;
  if (!config.emailBeta.enabled || !list.length) return true;
  const lower = String(email || '').trim().toLowerCase();
  const domain = lower.includes('@') ? `@${lower.split('@')[1]}` : '';
  return list.includes(lower) || (domain && list.includes(domain));
}

/**
 * Normalise un objet de ciblage vers le format unifié, avec rétrocompatibilité
 * de l'ancien format (`type: 'subscribers'|'non_subscribers'|'all'|'user'|'users'`).
 * @param {unknown} rawTarget
 */
export function normalizeTarget(rawTarget = {}) {
  const raw = rawTarget && typeof rawTarget === 'object' ? rawTarget : {};
  const tiers = Array.isArray(raw.subscription_tiers)
    ? [...new Set(raw.subscription_tiers.map((t) => String(t ?? '').trim().toUpperCase()).filter((t) => VALID_SUBSCRIPTION_TIERS.has(t)))]
    : [];
  const userIds = Array.isArray(raw.user_ids)
    ? [...new Set(raw.user_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];

  const normalized = {
    newsletter_subscribers: Boolean(raw.newsletter_subscribers),
    all_members: Boolean(raw.all_members),
    subscription_tiers: tiers,
    user_ids: userIds,
    _legacy_non_subscribers: Boolean(raw._legacy_non_subscribers),
  };

  // Rétrocompatibilité avec l'ancien format `{ type, user_id, user_ids }`.
  if (typeof raw.type === 'string') {
    if (raw.type === 'all') normalized.all_members = true;
    else if (raw.type === 'subscribers') normalized.subscription_tiers = ['ESSENTIEL', 'CONFORT', 'PREMIUM'];
    else if (raw.type === 'non_subscribers') normalized._legacy_non_subscribers = true;
    else if (raw.type === 'user' && raw.user_id) {
      const uid = Number(raw.user_id);
      if (Number.isInteger(uid) && uid > 0 && !normalized.user_ids.includes(uid)) {
        normalized.user_ids.push(uid);
      }
    }
  }

  return normalized;
}

/**
 * Valide la compatibilité d'un ciblage avec un type d'e-mail.
 * @param {'newsletter' | 'important' | 'announcement'} emailType
 * @param {ReturnType<typeof normalizeTarget>} target
 * @returns {{valid: boolean, reason?: string}}
 */
export function validateTargetForEmailType(emailType, target) {
  if (emailType === 'newsletter') {
    if (target.all_members || target.subscription_tiers.length > 0 || target._legacy_non_subscribers) {
      return {
        valid: false,
        reason: 'Une newsletter ne peut cibler que les abonnés newsletter ou des utilisateurs précis.',
      };
    }
  } else if (emailType === 'important') {
    if (target.newsletter_subscribers) {
      return {
        valid: false,
        reason: 'Une communication importante ne peut pas cibler les abonnés newsletter publics.',
      };
    }
  } else if (emailType === 'announcement') {
    if (target.all_members) {
      return {
        valid: false,
        reason: 'Une annonce ne peut pas cibler tous les membres.',
      };
    }
  }
  return { valid: true };
}

/**
 * Résout et déduplique les destinataires par e-mail en minuscules (`Map<emailLower, recipient>`).
 * Les fiches membres (`users`) sont ajoutées avant les abonnés publics (`newsletter_subscribers`)
 * afin de toujours conserver `userId` et `notifyMarketing` lorsqu'un e-mail existe dans les deux tables.
 * @param {unknown} rawTarget
 */
export function resolveTargetRecipients(rawTarget = {}) {
  const target = normalizeTarget(rawTarget);
  const recipients = new Map();

  const addUser = (u) => {
    const key = String(u.email || '').trim().toLowerCase();
    if (!key || recipients.has(key)) return;
    recipients.set(key, {
      email: u.email,
      emailLower: key,
      userId: u.id,
      displayName: u.display_name || '',
      firstName: u.first_name || u.display_name || '',
      notifyMarketing: Boolean(u.notify_marketing),
      isMember: true,
    });
  };

  const addSubscriber = (sub) => {
    const key = String(sub.email || '').trim().toLowerCase();
    if (!key || recipients.has(key)) return;
    recipients.set(key, {
      email: sub.email,
      emailLower: key,
      userId: null,
      displayName: sub.first_name || '',
      firstName: sub.first_name || '',
      notifyMarketing: true,
      isMember: false,
    });
  };

  if (target.all_members) {
    const rows = db.prepare(`SELECT id, email, display_name, first_name, notify_marketing FROM users WHERE role = 'member'`).all();
    for (const u of rows) addUser(u);
  }

  if (target.subscription_tiers.length > 0) {
    const ph = target.subscription_tiers.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT id, email, display_name, first_name, notify_marketing
         FROM users
        WHERE role = 'member' AND subscription_status = 'active' AND subscription_tier IN (${ph})`
    ).all(...target.subscription_tiers);
    for (const u of rows) addUser(u);
  }

  if (target._legacy_non_subscribers) {
    const rows = db.prepare(
      `SELECT id, email, display_name, first_name, notify_marketing
         FROM users
        WHERE role = 'member' AND subscription_status != 'active'`
    ).all();
    for (const u of rows) addUser(u);
  }

  if (target.user_ids.length > 0) {
    const ph = target.user_ids.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT id, email, display_name, first_name, notify_marketing FROM users WHERE id IN (${ph})`
    ).all(...target.user_ids);
    for (const u of rows) addUser(u);
  }

  if (target.newsletter_subscribers) {
    const memberSubs = db.prepare(
      `SELECT id, email, display_name, first_name, notify_marketing
         FROM users
        WHERE role = 'member' AND notify_marketing = 1`
    ).all();
    for (const u of memberSubs) addUser(u);

    const publicSubs = db.prepare(
      `SELECT email, first_name FROM newsletter_subscribers WHERE subscribed = 1`
    ).all();
    for (const sub of publicSubs) addSubscriber(sub);
  }

  return Array.from(recipients.values());
}

function evaluateAudience(recipients, { bypassOptOut = false } = {}) {
  let optOut = 0;
  let betaExcluded = 0;
  const eligibleRecipients = [];
  for (const r of recipients) {
    if (!bypassOptOut && !r.notifyMarketing) {
      optOut++;
      continue;
    }
    if (!isBetaAllowedEmail(r.email)) {
      betaExcluded++;
      continue;
    }
    eligibleRecipients.push(r);
  }
  const eligible = eligibleRecipients.length;
  const betaEnabled = config.emailBeta.enabled;
  const betaMax = config.emailBeta.maxRecipients;
  return {
    total: recipients.length,
    eligible,
    opt_out: optOut,
    beta_excluded: betaExcluded,
    beta_enabled: betaEnabled,
    beta_max_recipients: betaMax,
    beta_blocked: betaEnabled && eligible > betaMax,
    eligibleRecipients,
  };
}

/**
 * POST /api/admin/email/audience - compte les destinataires d'un ciblage avant envoi
 * et vérifie sa compatibilité avec `email_type`.
 * @returns 200 `{compatible, incompatibility_reason?, email_type, total, eligible, opt_out, beta_excluded, beta_enabled, beta_max_recipients, beta_blocked}`
 */
emailsRouter.post('/audience', (req, res) => {
  const b = req.body || {};
  const emailType = normalizeCampaignKind(b.email_type || b.kind);
  const target = normalizeTarget(b.target || {});
  const validation = validateTargetForEmailType(emailType, target);
  const recipients = resolveTargetRecipients(target);
  const summary = evaluateAudience(recipients, { bypassOptOut: emailType === 'important' });
  res.json({
    compatible: validation.valid,
    ...(validation.valid ? {} : { incompatibility_reason: validation.reason }),
    email_type: emailType,
    total: summary.total,
    eligible: summary.eligible,
    opt_out: summary.opt_out,
    beta_excluded: summary.beta_excluded,
    beta_enabled: summary.beta_enabled,
    beta_max_recipients: summary.beta_max_recipients,
    beta_blocked: summary.beta_blocked,
  });
});

/**
 * POST /api/admin/email/send - envoi manuel à un membre, une sélection, un segment ou tous.
 *
 * Corps attendu : `{code?, subject?, body_html?, blocks?, preheader?, campaign_id?, email_type?, kind?,
 * target: {newsletter_subscribers?, all_members?, subscription_tiers?, user_ids?}}`.
 * Les destinataires sont résolus DEPUIS LA BASE à partir d'identifiants : aucune adresse
 * arbitraire ne peut être injectée. L'opt-out marketing (sauf `important`) et les garde-fous bêta sont respectés.
 *
 * @returns 200 `{ok, total, sent, skipped, failed, blocked, quota}`
 *          · 400 `CIBLAGE_INCOMPATIBLE` · 400 `AUCUN_DESTINATAIRE` · 400 `CONTENU_REQUIS` · 400 `BETA_PLAFOND_DESTINATAIRES`
 */
emailsRouter.post('/send', async (req, res) => {
  try {
    const b = req.body || {};
    const emailType = normalizeCampaignKind(b.email_type || b.kind);
    const target = normalizeTarget(b.target || {});
    const validation = validateTargetForEmailType(emailType, target);
    if (!validation.valid) {
      return res.status(400).json({ error: 'CIBLAGE_INCOMPATIBLE', message: validation.reason });
    }

    const recipients = resolveTargetRecipients(target);
    if (!recipients.length) return res.status(400).json({ error: 'AUCUN_DESTINATAIRE' });

    const preheader = String(b.preheader ?? '').trim().slice(0, 200);
    const compiledHtml = Array.isArray(b.blocks)
      ? renderBlocksToHtml(b.blocks, { baseUrl: baseUrl() })
      : String(b.body_html ?? '');
    if (!b.code && !(b.subject && compiledHtml)) return res.status(400).json({ error: 'CONTENU_REQUIS' });

    const isImportant = emailType === 'important';
    const bypassOptOut = isImportant;
    const marketing = !isImportant;

    const audience = evaluateAudience(recipients, { bypassOptOut });
    if (audience.beta_blocked) {
      return res.status(400).json({
        error: 'BETA_PLAFOND_DESTINATAIRES',
        max: audience.beta_max_recipients,
        eligible: audience.eligible,
      });
    }

    const templateCode = emailType;

    // Rendu par destinataire (vars personnalisées : prénom, lien espace).
    let sent = 0, skipped = 0, failed = 0, blocked = 0;
    for (const rec of recipients) {
      if (!bypassOptOut && !rec.notifyMarketing) {
        skipped++;
        continue;
      }
      if (!isBetaAllowedEmail(rec.email)) {
        skipped++;
        continue;
      }
      let r;
      if (rec.userId) {
        if (b.code) {
          r = await sendToUser({ userId: rec.userId, code: b.code, marketing, bypassOptOut });
        } else {
          r = await sendCustomToUser(rec.userId, b.subject, compiledHtml, {
            preheader,
            templateCode,
            marketing,
            bypassOptOut,
          });
        }
      } else {
        // Abonné public `newsletter_subscribers` (sans compte utilisateur).
        const vars = {
          first_name: rec.firstName || '',
          client_name: rec.firstName || '',
          dashboard_url: `${baseUrl()}/mon-espace`,
          site_name: 'Cazalia',
        };
        if (b.code) {
          const rendered = renderTemplate(b.code, vars, { marketing: true });
          if (!rendered) {
            r = { sent: false, reason: 'TEMPLATE_INTROUVABLE' };
          } else {
            r = await sendMail({
              to: rec.email,
              toUserId: null,
              subject: rendered.subject,
              html: rendered.html,
              templateCode: b.code,
              marketing: true,
            });
          }
        } else {
          const rendered = renderRaw(b.subject, compiledHtml, vars, {
            footer: 'marketing',
            preheader,
          });
          r = await sendMail({
            to: rec.email,
            toUserId: null,
            subject: rendered.subject,
            html: rendered.html,
            templateCode,
            marketing: true,
          });
        }
      }
      if (r.sent) sent++;
      else if (r.reason === 'OPT_OUT') skipped++;
      else if (QUOTA_REASONS.has(r.reason)) {
        // Plafond du jour atteint : les destinataires suivants seraient refusés
        // de la même façon. On arrête et on rend compte du reste à envoyer.
        blocked = recipients.length - sent - skipped - failed;
        break;
      } else failed++;
    }

    if (b.campaign_id && sent > 0) {
      db.prepare(
        `UPDATE email_campaigns
            SET status = 'sent', last_sent_at = datetime('now'), last_sent_count = ?, updated_at = datetime('now')
          WHERE id = ?`
      ).run(sent, Number(b.campaign_id));
    }

    res.json({ ok: true, total: recipients.length, sent, skipped, failed, blocked, quota: getQuota() });
  } catch (err) { sendBusinessError(res, err); }
});

// Refus liés au plafond quotidien : ils interrompent un envoi de masse au lieu
// d'être comptés en échecs individuels (cf. POST /send).
const QUOTA_REASONS = new Set(['QUOTA_JOURNALIER_ATTEINT', 'QUOTA_RESERVE_TRANSACTIONNEL']);

const getUser = db.prepare(`SELECT id, email, display_name, first_name, notify_marketing FROM users WHERE id = ?`);
/**
 * Envoie un sujet/corps ad hoc à un utilisateur, en respectant son opt-out marketing
 * sauf si `bypassOptOut` est activé (communication importante de service).
 *
 * @param {number} userId Destinataire (résolu en base).
 * @param {string} subject Sujet, avec marqueurs `{{variable}}`.
 * @param {string} bodyHtml Corps HTML, avec marqueurs `{{variable}}`.
 * @param {{preheader?: string, templateCode?: string, marketing?: boolean, bypassOptOut?: boolean}} [options]
 * @returns {Promise<{sent: boolean, reason?: string}>}
 */
async function sendCustomToUser(
  userId,
  subject,
  bodyHtml,
  { preheader = '', templateCode = 'manual', marketing = true, bypassOptOut = false } = {}
) {
  const u = getUser.get(userId);
  if (!u) return { sent: false, reason: 'UTILISATEUR_INTROUVABLE' };
  if (!bypassOptOut && marketing && !u.notify_marketing) return { sent: false, reason: 'OPT_OUT' };
  const vars = { client_name: u.display_name, first_name: u.first_name || u.display_name, dashboard_url: `${baseUrl()}/mon-espace`, site_name: 'Cazalia' };
  const rendered = renderRaw(subject, bodyHtml, vars, { footer: marketing ? 'marketing' : 'account', preheader });
  return sendMail({ to: u.email, toUserId: u.id, subject: rendered.subject, html: rendered.html, templateCode, marketing });
}

// ── Journal ──────────────────────────────────────────────────────────────────
/**
 * GET /api/admin/email/log - journal des envois, filtrable et paginé.
 * Le journal ne contient ni corps de message ni pièce jointe : uniquement le
 * destinataire, le gabarit, le sujet, le fournisseur et le statut - ce dernier
 * étant enrichi par les webhooks de délivrabilité (remis, rejeté, spam…).
 *
 * L'identifiant de message du fournisseur n'est PAS exposé : il ne sert qu'au
 * recollage interne des événements.
 *
 * Paramètres de requête (tous facultatifs) : `email` (recherche partielle, sans
 * casse, dans le destinataire), `status`, `template_code`, `limit` (1-200, 100
 * par défaut), `offset`.
 *
 * @returns 200 `{log, total, limit, offset, quota}` - `total` : nombre de lignes
 *          correspondant au filtre, indépendamment de la pagination.
 */
emailsRouter.get('/log', (req, res) => {
  const q = (k) => (typeof req.query[k] === 'string' ? req.query[k].trim() : '');
  const where = [];
  const params = {};
  if (q('email')) {
    // `instr` plutôt que LIKE : aucun joker (%, _) à échapper dans la saisie.
    where.push(`instr(lower(to_email), lower(@email)) > 0`);
    params.email = q('email');
  }
  if (q('status')) { where.push(`status = @status`); params.status = q('status'); }
  if (q('template_code')) { where.push(`template_code = @template_code`); params.template_code = q('template_code'); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // Entiers bornés : `Number('1e400')` vaut Infinity et `1e20` n'est pas liable par
  // better-sqlite3 (« datatype mismatch » => 500). Toute valeur non finie retombe sur le défaut.
  const intParam = (raw, def, min, max) => {
    // Absent, vide ou répété (tableau) : défaut. `0` est une vraie valeur, ramenée à `min`.
    if (typeof raw !== 'string' || raw.trim() === '') return def;
    const n = Math.trunc(Number(raw));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const limit = intParam(req.query.limit, 100, 1, 200);
  const offset = intParam(req.query.offset, 0, 0, MAX_LOG_OFFSET);
  res.json({
    log: db.prepare(
      `SELECT id, to_email, template_code, subject, status, error, provider, updated_at, created_at
         FROM email_log ${clause} ORDER BY id DESC LIMIT @limit OFFSET @offset`
    ).all({ ...params, limit, offset }),
    total: db.prepare(`SELECT COUNT(*) AS n FROM email_log ${clause}`).get(params).n,
    limit,
    offset,
    quota: getQuota(),
  });
});
