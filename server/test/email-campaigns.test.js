// Tests de l'éditeur guidé (blocs HTML DA Cazalia), brouillons, aperçu,
// envoi [TEST], ciblage par segment et garde-fous bêta.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-campaigns-')), 'test.db');
process.env.DB_PATH = TMP_DB;
process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SCRYPT_N = '16384';

const { db } = await import('../src/db.js');
const { config } = await import('../src/config.js');
const { renderBlocksToHtml, sanitizeButtonUrl } = await import('../src/lib/emailBlocks.js');
const { emailsRouter } = await import('../src/routes/emails.js');

test.after(() => { fs.rmSync(path.dirname(TMP_DB), { recursive: true, force: true }); });

// Mini-invocateur synchrone/async sur le routeur Express sans ouvrir de socket TCP.
async function callRouter(method, url, body = null, user = { id: 1, role: 'admin', email: 'admin@cazalia.fr', display_name: 'Admin', first_name: 'Alice' }) {
  return new Promise((resolve, reject) => {
    const req = {
      method: method.toUpperCase(),
      url,
      originalUrl: `/api/admin/email${url}`,
      path: url.split('?')[0],
      query: {},
      headers: {},
      body,
      user,
    };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); },
      send(payload) { resolve({ status: this.statusCode, body: payload }); },
    };
    emailsRouter.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: 404, body: null });
    });
  });
}

test('emailBlocks : rendu inline DA Cazalia, échappement XSS et préservation {{first_name}}', () => {
  const html = renderBlocksToHtml([
    { type: 'heading', eyebrow: 'Newsletter', text: 'Bonjour {{first_name}} <script>alert(1)</script>' },
    { type: 'paragraph', text: 'Ligne 1\nLigne 2' },
    { type: 'callout', tone: 'accent', title: 'Info', text: 'Rendez-vous jeudi' },
    { type: 'button', label: 'Voir', url: 'javascript:alert(1)' },
    { type: 'list', title: 'Programme', items: ['Café', 'Atelier'] },
    { type: 'divider' },
    { type: 'signature', text: 'L’équipe' },
  ]);

  assert.match(html, /#1c3155/);
  assert.match(html, /#b85f3e/);
  assert.match(html, /Bonjour \{\{first_name\}\} &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Ligne 1<br>Ligne 2/);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /href="\{\{dashboard_url\}\}"/);
  assert.equal(sanitizeButtonUrl('/tarifs', 'https://cazalia.fr'), 'https://cazalia.fr/tarifs');
});

test('campagnes : création, modification, duplication, aperçu avec préheader et suppression', async () => {
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, display_name, first_name, password_hash, role)
     VALUES (1, 'admin@cazalia.fr', 'Alice Admin', 'Alice', 'hash', 'admin')`
  ).run();

  const created = await callRouter('POST', '/campaigns', {
    title: 'Newsletter Octobre',
    kind: 'newsletter',
    subject: 'Quoi de neuf {{first_name}} ?',
    preheader: 'Le programme du mois',
    blocks: [{ type: 'paragraph', text: 'Bienvenue au coworking.' }],
    target: { type: 'subscribers' },
  });
  assert.equal(created.status, 201);
  const id = created.body.campaign.id;
  assert.equal(created.body.campaign.status, 'draft');

  const updated = await callRouter('PUT', `/campaigns/${id}`, {
    subject: 'Quoi de neuf ce mois-ci ?',
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.campaign.subject, 'Quoi de neuf ce mois-ci ?');

  const dup = await callRouter('POST', `/campaigns/${id}/duplicate`, {});
  assert.equal(dup.status, 201);
  assert.match(dup.body.campaign.title, /\(copie\)$/);

  const prev = await callRouter('POST', '/preview', {
    subject: 'Sujet test',
    preheader: 'Mon préheader caché',
    blocks: [{ type: 'heading', eyebrow: 'Test', text: 'Titre' }],
  });
  assert.equal(prev.status, 200);
  assert.match(prev.body.html, /Mon préheader caché/);
  assert.match(prev.body.html, /#1c3155/);

  const del = await callRouter('DELETE', `/campaigns/${dup.body.campaign.id}`);
  assert.equal(del.status, 200);
});

test('ciblage audience & garde-fous bêta (plafond destinataires et liste blanche)', async () => {
  db.prepare(`DELETE FROM users WHERE id > 1`).run();
  const ins = db.prepare(
    `INSERT INTO users (email, display_name, first_name, password_hash, role, subscription_status, notify_marketing)
     VALUES (?, ?, ?, 'hash', 'member', ?, ?)`
  );
  ins.run('sub1@cazalia.fr', 'Sub 1', 'Sub1', 'active', 1);
  ins.run('sub2@gmail.com', 'Sub 2', 'Sub2', 'active', 1);
  ins.run('sub_optout@gmail.com', 'Sub OptOut', 'Sub3', 'active', 0);
  ins.run('free1@gmail.com', 'Free 1', 'Free1', 'none', 1);

  const prevBeta = { ...config.emailBeta };
  try {
    config.emailBeta.enabled = false;
    config.emailBeta.allowlist = [];

    const subs = await callRouter('POST', '/audience', { target: { type: 'subscribers' } });
    assert.equal(subs.status, 200);
    assert.equal(subs.body.total, 3);
    assert.equal(subs.body.eligible, 2);
    assert.equal(subs.body.opt_out, 1);
    assert.equal(subs.body.beta_blocked, false);

    const nonSubs = await callRouter('POST', '/audience', { target: { type: 'non_subscribers' } });
    assert.equal(nonSubs.body.total, 1);
    assert.equal(nonSubs.body.eligible, 1);

    // Active le mode bêta avec plafond à 1 destinataire et liste blanche @cazalia.fr
    config.emailBeta.enabled = true;
    config.emailBeta.maxRecipients = 1;
    config.emailBeta.allowlist = ['@cazalia.fr'];

    const betaAud = await callRouter('POST', '/audience', { target: { type: 'all' } });
    assert.equal(betaAud.body.eligible, 1); // seul sub1@cazalia.fr passe opt-in + allowlist
    assert.equal(betaAud.body.beta_excluded, 2);
    assert.equal(betaAud.body.beta_blocked, false);

    // Sans liste blanche mais plafond à 1 -> 3 éligibles => bloqué !
    config.emailBeta.allowlist = [];
    const blockedAud = await callRouter('POST', '/audience', { target: { type: 'all' } });
    assert.equal(blockedAud.body.eligible, 3);
    assert.equal(blockedAud.body.beta_blocked, true);

    const blockedSend = await callRouter('POST', '/send', {
      subject: 'Newsletter',
      blocks: [{ type: 'paragraph', text: 'Bonjour' }],
      kind: 'newsletter',
      target: { type: 'all' },
    });
    assert.equal(blockedSend.status, 400);
    assert.equal(blockedSend.body.error, 'BETA_PLAFOND_DESTINATAIRES');
  } finally {
    Object.assign(config.emailBeta, prevBeta);
  }
});

test('send-test force le destinataire à admin@cazalia.fr et préfixe [TEST]', async () => {
  db.prepare(`DELETE FROM email_log`).run();
  const r = await callRouter('POST', '/send-test', {
    subject: 'Newsletter de test',
    preheader: 'Aperçu',
    blocks: [{ type: 'paragraph', text: 'Bonjour {{first_name}}' }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.to, 'admin@cazalia.fr');

  const logRow = db.prepare(`SELECT * FROM email_log ORDER BY id DESC LIMIT 1`).get();
  assert.equal(logRow.to_email, 'admin@cazalia.fr');
  assert.equal(logRow.template_code, 'campaign_test');
  assert.equal(logRow.subject, '[TEST] Newsletter de test');
});
