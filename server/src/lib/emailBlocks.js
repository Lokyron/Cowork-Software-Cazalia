// Moteur de rendu de blocs guidés vers du HTML d'e-mail inline compatible
// Outlook / Gmail / Apple Mail, fidèle à la direction artistique Cazalia.
// Les blocs sont saisis par la gestionnaire dans l'éditeur guidé ; tout texte
// utilisateur est échappé (les marqueurs {{variable}} restent intacts pour
// être interpolés ensuite par `renderRaw` dans `lib/mailer.js`).

import { escapeHtml } from './html.js';

export const CAMPAIGN_KINDS = ['newsletter', 'important', 'announcement'];

/**
 * Normalise un type de campagne (rétrocompatibilité `'targeted'` -> `'announcement'`).
 * @param {unknown} raw
 * @returns {'newsletter' | 'important' | 'announcement'}
 */
export function normalizeCampaignKind(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'targeted') return 'announcement';
  if (CAMPAIGN_KINDS.includes(v)) return v;
  return 'newsletter';
}

export const BLOCK_TYPES = [
  'heading',
  'paragraph',
  'callout',
  'button',
  'list',
  'divider',
  'signature',
];

const CALLOUT_TONES = {
  info: {
    bg: '#f5f8ff',
    border: '#d7e3fc',
    titleColor: '#1c3155',
  },
  accent: {
    bg: '#fdf4f0',
    border: '#e8c4b4',
    titleColor: '#9c4e31',
  },
  success: {
    bg: '#eef7ee',
    border: '#c7e3c7',
    titleColor: '#2f7a33',
  },
};

/**
 * Convertit des sauts de ligne en `<br>` après échappement HTML.
 * @param {unknown} text
 * @returns {string}
 */
function nl2brEscaped(text) {
  return escapeHtml(String(text ?? '')).replace(/\r?\n/g, '<br>');
}

/**
 * Valide une URL de bouton d'e-mail : autorise uniquement https://, http://,
 * mailto:, un chemin relatif `/...` ou le marqueur `{{dashboard_url}}`.
 * @param {unknown} raw
 * @param {string} [baseUrl]
 * @returns {string}
 */
export function sanitizeButtonUrl(raw, baseUrl = '') {
  const v = String(raw ?? '').trim();
  if (!v) return '{{dashboard_url}}';
  if (/^\{\{\s*dashboard_url\s*\}\}(?:\/[^\s<>"']*)?$/i.test(v)) return v;
  if (/^https?:\/\/[^\s<>"']+$/i.test(v)) return v;
  if (/^mailto:[^\s<>"']+$/i.test(v)) return v;
  if (/^\/[^\s<>"']*$/.test(v) && baseUrl) {
    return `${baseUrl.replace(/\/$/, '')}${v}`;
  }
  return '{{dashboard_url}}';
}

/**
 * Normalise une liste de blocs provenant de l'interface ou de la base.
 * @param {unknown} rawBlocks
 * @returns {Array<Record<string, unknown>>}
 */
export function normalizeBlocks(rawBlocks) {
  if (!Array.isArray(rawBlocks)) return [];
  return rawBlocks
    .filter((b) => b && typeof b === 'object' && BLOCK_TYPES.includes(b.type))
    .slice(0, 40)
    .map((b) => {
      switch (b.type) {
        case 'heading':
          return {
            type: 'heading',
            eyebrow: String(b.eyebrow ?? '').slice(0, 80),
            text: String(b.text ?? '').slice(0, 200),
          };
        case 'paragraph':
          return {
            type: 'paragraph',
            text: String(b.text ?? '').slice(0, 4000),
          };
        case 'callout':
          return {
            type: 'callout',
            tone: Object.hasOwn(CALLOUT_TONES, b.tone) ? b.tone : 'info',
            title: String(b.title ?? '').slice(0, 160),
            text: String(b.text ?? '').slice(0, 2000),
          };
        case 'button':
          return {
            type: 'button',
            label: String(b.label ?? '').slice(0, 80),
            url: String(b.url ?? '').slice(0, 500),
          };
        case 'list':
          return {
            type: 'list',
            title: String(b.title ?? '').slice(0, 160),
            items: Array.isArray(b.items)
              ? b.items.map((it) => String(it ?? '').trim().slice(0, 300)).filter(Boolean).slice(0, 20)
              : [],
          };
        case 'divider':
          return { type: 'divider' };
        case 'signature':
          return {
            type: 'signature',
            text: String(b.text ?? '').slice(0, 400),
          };
        default:
          return { type: 'divider' };
      }
    });
}

/**
 * Compile un tableau de blocs guidés en HTML interne (destiné à `renderRaw` / `wrapHtml`).
 * @param {unknown} rawBlocks
 * @param {{baseUrl?: string}} [options]
 * @returns {string}
 */
export function renderBlocksToHtml(rawBlocks, { baseUrl = '' } = {}) {
  const blocks = normalizeBlocks(rawBlocks);
  if (!blocks.length) return '';

  const parts = [];
  for (const b of blocks) {
    if (b.type === 'heading') {
      const eyebrow = b.eyebrow.trim()
        ? `<p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#b85f3e;">${escapeHtml(b.eyebrow.trim())}</p>`
        : '';
      const title = b.text.trim()
        ? `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:700;color:#1c3155;">${escapeHtml(b.text.trim())}</h1>`
        : '';
      if (eyebrow || title) parts.push(`${eyebrow}${title}`);
    } else if (b.type === 'paragraph') {
      if (!b.text.trim()) continue;
      parts.push(
        `<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#182135;">${nl2brEscaped(b.text.trim())}</p>`
      );
    } else if (b.type === 'callout') {
      const t = CALLOUT_TONES[b.tone] || CALLOUT_TONES.info;
      if (!b.title.trim() && !b.text.trim()) continue;
      const titleHtml = b.title.trim()
        ? `<p style="margin:0 0 6px;font-size:15px;font-weight:700;color:${t.titleColor};">${escapeHtml(b.title.trim())}</p>`
        : '';
      const textHtml = b.text.trim()
        ? `<p style="margin:0;font-size:14px;line-height:1.6;color:#182135;">${nl2brEscaped(b.text.trim())}</p>`
        : '';
      parts.push(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;background:${t.bg};border:1px solid ${t.border};border-radius:10px;">`
        + `<tr><td style="padding:16px 18px;">${titleHtml}${textHtml}</td></tr></table>`
      );
    } else if (b.type === 'button') {
      const label = b.label.trim();
      if (!label) continue;
      const href = escapeHtml(sanitizeButtonUrl(b.url, baseUrl));
      parts.push(
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 20px;border-collapse:separate;"><tr>`
        + `<td align="center" bgcolor="#1c3155" height="44" class="em-btn" style="background:#1c3155;border-radius:9px;mso-padding-alt:14px 22px;">`
        + `<a href="${href}" style="display:block;padding:14px 22px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;line-height:16px;border-radius:9px;">${escapeHtml(label)}</a>`
        + `</td></tr></table>`
      );
    } else if (b.type === 'list') {
      if (!b.items.length) continue;
      const titleHtml = b.title.trim()
        ? `<p style="margin:0 0 8px;font-size:15px;font-weight:700;color:#1c3155;">${escapeHtml(b.title.trim())}</p>`
        : '';
      const rows = b.items
        .map(
          (item) =>
            `<tr><td valign="top" width="18" style="padding:3px 0;color:#b85f3e;font-weight:700;font-size:15px;">•</td>`
            + `<td style="padding:3px 0;font-size:14px;line-height:1.55;color:#182135;">${nl2brEscaped(item)}</td></tr>`
        )
        .join('');
      parts.push(
        `<div style="margin:14px 0;">${titleHtml}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table></div>`
      );
    } else if (b.type === 'divider') {
      parts.push(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0;">`
        + `<tr><td style="border-top:1px solid #e2e8f0;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>`
      );
    } else if (b.type === 'signature') {
      if (!b.text.trim()) continue;
      parts.push(
        `<p style="margin:18px 0 0;font-size:14px;line-height:1.6;color:#5b6577;">${nl2brEscaped(b.text.trim())}</p>`
      );
    }
  }
  return parts.join('\n');
}
