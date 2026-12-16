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
  db.prepare(`DELETE FROM newsletter_subscribers`).run();
  const ins = db.prepare(
    `INSERT INTO users (email, display_name, first_name, password_hash, role, subscription_status, subscription_tier, notify_marketing)
     VALUES (?, ?, ?, 'hash', 'member', ?, ?, ?)`
  );
  ins.run('sub1@cazalia.fr', 'Sub 1', 'Sub1', 'active', 'ESSENTIEL', 1);
  ins.run('sub2@gmail.com', 'Sub 2', 'Sub2', 'active', 'CONFORT', 1);
  ins.run('sub_optout@gmail.com', 'Sub OptOut', 'Sub3', 'active', 'PREMIUM', 0);
  ins.run('free1@gmail.com', 'Free 1', 'Free1', 'none', 'NONE', 1);

  const prevBeta = { ...config.emailBeta };
  try {
    config.emailBeta.enabled = false;
    config.emailBeta.allowlist = [];

    const subs = await callRouter('POST', '/audience', {
      email_type: 'announcement',
      target: { subscription_tiers: ['ESSENTIEL', 'CONFORT', 'PREMIUM'] },
    });
    assert.equal(subs.status, 200);
    assert.equal(subs.body.compatible, true);
    assert.equal(subs.body.total, 3);
    assert.equal(subs.body.eligible, 2);
    assert.equal(subs.body.opt_out, 1);
    assert.equal(subs.body.beta_blocked, false);

    const nonSubs = await callRouter('POST', '/audience', {
      email_type: 'important',
      target: { type: 'non_subscribers' },
    });
    assert.equal(nonSubs.body.compatible, true);
    assert.equal(nonSubs.body.total, 1);
    assert.equal(nonSubs.body.eligible, 1);

    // Active le mode bêta avec plafond à 1 destinataire et liste blanche @cazalia.fr
    config.emailBeta.enabled = true;
    config.emailBeta.maxRecipients = 1;
    config.emailBeta.allowlist = ['@cazalia.fr'];

    const betaAud = await callRouter('POST', '/audience', {
      email_type: 'important',
      target: { all_members: true },
    });
    assert.equal(betaAud.body.compatible, true);
    assert.equal(betaAud.body.eligible, 1); // seul sub1@cazalia.fr passe allowlist
    assert.equal(betaAud.body.beta_excluded, 3);
    assert.equal(betaAud.body.beta_blocked, false);

    // Sans liste blanche mais plafond à 1 -> 4 éligibles (important bypass opt-out) => bloqué !
    config.emailBeta.allowlist = [];
    const blockedAud = await callRouter('POST', '/audience', {
      email_type: 'important',
      target: { all_members: true },
    });
    assert.equal(blockedAud.body.eligible, 4);
    assert.equal(blockedAud.body.beta_blocked, true);

    const blockedSend = await callRouter('POST', '/send', {
      subject: 'Note importante',
      blocks: [{ type: 'paragraph', text: 'Bonjour' }],
      email_type: 'important',
      target: { all_members: true },
    });
    assert.equal(blockedSend.status, 400);
    assert.equal(blockedSend.body.error, 'BETA_PLAFOND_DESTINATAIRES');
  } finally {
    Object.assign(config.emailBeta, prevBeta);
  }
});

test('matrice de compatibilité email_type / target : rejet CIBLAGE_INCOMPATIBLE', async () => {
  const cases = [
    { email_type: 'newsletter', target: { all_members: true } },
    { email_type: 'newsletter', target: { subscription_tiers: ['ESSENTIEL'] } },
    { email_type: 'important', target: { newsletter_subscribers: true } },
    { email_type: 'announcement', target: { all_members: true } },
    { kind: 'targeted', target: { all_members: true } }, // targeted normalisé en announcement
  ];

  for (const c of cases) {
    const aud = await callRouter('POST', '/audience', c);
    assert.equal(aud.status, 200);
    assert.equal(aud.body.compatible, false);
    assert.ok(aud.body.incompatibility_reason);

    const snd = await callRouter('POST', '/send', {
      ...c,
      subject: 'Test',
      blocks: [{ type: 'paragraph', text: 'Contenu' }],
    });
    assert.equal(snd.status, 400);
    assert.equal(snd.body.error, 'CIBLAGE_INCOMPATIBLE');
  }
});

test('déduplication, abonnés publics newsletter_subscribers, formules et bypass opt-out sur important', async () => {
  db.prepare(`DELETE FROM users WHERE id > 1`).run();
  db.prepare(`DELETE FROM newsletter_subscribers`).run();
  db.prepare(`DELETE FROM email_log`).run();

  const prevBeta = { ...config.emailBeta };
  config.emailBeta.enabled = false;
  config.emailBeta.allowlist = [];

  try {
    const ins = db.prepare(
      `INSERT INTO users (email, display_name, first_name, password_hash, role, subscription_status, subscription_tier, notify_marketing)
       VALUES (?, ?, ?, 'hash', 'member', ?, ?, ?)`
    );
    const idEss = ins.run('ess@cazalia.fr', 'Essentiel', 'Alice', 'active', 'ESSENTIEL', 1).lastInsertRowid;
    const idConf = ins.run('conf@cazalia.fr', 'Confort OptOut', 'Bob', 'active', 'CONFORT', 0).lastInsertRowid;
    ins.run('prem@cazalia.fr', 'Premium', 'Chloé', 'active', 'PREMIUM', 1);

    // Abonnés publics : un doublon (casse différente) d'un membre, un abonné actif, un désabonné.
    db.prepare(`INSERT INTO newsletter_subscribers (email, first_name, subscribed) VALUES (?, ?, ?)`).run('ESS@cazalia.fr', 'AlicePub', 1);
    db.prepare(`INSERT INTO newsletter_subscribers (email, first_name, subscribed) VALUES (?, ?, ?)`).run('public@cazalia.fr', 'Léo', 1);
    db.prepare(`INSERT INTO newsletter_subscribers (email, first_name, subscribed) VALUES (?, ?, ?)`).run('unsub@cazalia.fr', 'Noa', 0);

    // 1) Newsletter : abonnés newsletter (ess@ + prem@ + public@) + user manuel (conf@ opt-out)
    //    ess@ est présent en membre ET en public -> dédupliqué en 1 seul destinataire (membre).
    const nlAud = await callRouter('POST', '/audience', {
      email_type: 'newsletter',
      target: { newsletter_subscribers: true, user_ids: [Number(idEss), Number(idConf)] },
    });
    assert.equal(nlAud.status, 200);
    assert.equal(nlAud.body.compatible, true);
    assert.equal(nlAud.body.total, 4); // ess, prem, public, conf
    assert.equal(nlAud.body.opt_out, 1); // conf
    assert.equal(nlAud.body.eligible, 3);

    const nlSend = await callRouter('POST', '/send', {
      email_type: 'newsletter',
      subject: 'Bonjour {{first_name}}',
      blocks: [{ type: 'paragraph', text: 'Actu du mois' }],
      target: { newsletter_subscribers: true, user_ids: [Number(idEss), Number(idConf)] },
    });
    assert.equal(nlSend.status, 200);
    assert.equal(nlSend.body.total, 4);
    assert.equal(nlSend.body.skipped, 1); // conf@ opt-out
    // En mode stub (SMTP non configuré), sendMail retourne sent: false -> failed = 3, mais les lignes sont journalisées dans email_log.
    const nlLogs = db.prepare(`SELECT to_email, to_user_id, subject, template_code FROM email_log ORDER BY id`).all();
    assert.equal(nlLogs.length, 3);
    const pubLog = nlLogs.find((l) => l.to_email === 'public@cazalia.fr');
    assert.ok(pubLog);
    assert.equal(pubLog.to_user_id, null);
    assert.equal(pubLog.subject, 'Bonjour Léo');
    assert.equal(pubLog.template_code, 'newsletter');

    // 2) Announcement : formule CONFORT + PREMIUM (Bob opt-out + Chloé opt-in)
    const annAud = await callRouter('POST', '/audience', {
      email_type: 'announcement',
      target: { subscription_tiers: ['CONFORT', 'PREMIUM'] },
    });
    assert.equal(annAud.body.compatible, true);
    assert.equal(annAud.body.total, 2);
    assert.equal(annAud.body.opt_out, 1);
    assert.equal(annAud.body.eligible, 1);

    // 3) Important : all_members -> bypass opt-out (Bob opt-out EST inclus !)
    db.prepare(`DELETE FROM email_log`).run();
    const impAud = await callRouter('POST', '/audience', {
      email_type: 'important',
      target: { all_members: true },
    });
    assert.equal(impAud.body.compatible, true);
    assert.equal(impAud.body.total, 3);
    assert.equal(impAud.body.opt_out, 0);
    assert.equal(impAud.body.eligible, 3);

    const impSend = await callRouter('POST', '/send', {
      email_type: 'important',
      subject: 'Fermeture exceptionnelle',
      blocks: [{ type: 'paragraph', text: 'Information importante' }],
      target: { all_members: true },
    });
    assert.equal(impSend.status, 200);
    assert.equal(impSend.body.skipped, 0);
    const impLogs = db.prepare(`SELECT to_email, template_code FROM email_log`).all();
    assert.equal(impLogs.length, 3);
    assert.ok(impLogs.some((l) => l.to_email === 'conf@cazalia.fr'));
    assert.ok(impLogs.every((l) => l.template_code === 'important'));
  } finally {
    Object.assign(config.emailBeta, prevBeta);
  }
});

test('compatibilité lecture brouillon kind=targeted -> announcement', async () => {
  const info = db.prepare(
    `INSERT INTO email_campaigns (title, kind, subject, blocks_json, target_json)
     VALUES ('Ancien brouillon', 'targeted', 'Sujet', '[]', '{}')`
  ).run();
  const list = await callRouter('GET', '/campaigns');
  assert.equal(list.status, 200);
  const found = list.body.campaigns.find((c) => c.id === Number(info.lastInsertRowid));
  assert.ok(found);
  assert.equal(found.kind, 'announcement');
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
