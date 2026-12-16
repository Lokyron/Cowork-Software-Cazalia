import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cazalia-qonto-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SCRYPT_N = '16384';

const { db } = await import('../src/db.js');
const { config } = await import('../src/config.js');
const { createSession } = await import('../src/auth.js');
const { attachUser } = await import('../src/middleware.js');
const { qontoRouter } = await import('../src/routes/qonto.js');
const { syncUserToQonto, syncAllMembersToQonto } = await import('../src/lib/qonto.js');
const { adminUpdateUser, updateOwnProfile } = await import('../src/lib/users.js');

// Création d'un admin et d'un membre pour vérifier le contrôle d'accès.
const adminId = Number(
  db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES ('admin.qonto@cazalia.fr', 'Admin Qonto', 'Admin', 'Qonto', '0600000001', 'h', 'admin', 1)`
  ).run().lastInsertRowid
);
const memberId = Number(
  db.prepare(
    `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
     VALUES ('member.qonto@cazalia.fr', 'Membre Qonto', 'Membre', 'Qonto', '0600000002', 'h', 'member', 1)`
  ).run().lastInsertRowid
);

const adminSid = createSession(adminId).id;
const memberSid = createSession(memberId).id;

const app = express();
app.use(cookieParser());
app.use(attachUser);
app.use('/api/admin/qonto', qontoRouter);

const origFetch = globalThis.fetch;

test.after(() => {
  globalThis.fetch = origFetch;
  db.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

/**
 * Exécute une requête HTTP simulée directement dans le routeur Express (sans socket TCP).
 */
function apiCall(routePath, { method = 'GET', sid = adminSid, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = {
      method,
      url: routePath,
      originalUrl: routePath,
      headers: sid ? { cookie: `${config.cookieName}=${sid}` } : {},
      body,
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
      get(name) { return this.headers[String(name).toLowerCase()]; },
    };

    const headersMap = new Map();
    const res = {
      statusCode: 200,
      headersSent: false,
      locals: {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      setHeader(name, value) {
        headersMap.set(String(name).toLowerCase(), String(value));
      },
      getHeader(name) {
        return headersMap.get(String(name).toLowerCase());
      },
      json(payload) {
        if (!headersMap.has('content-type')) {
          headersMap.set('content-type', 'application/json; charset=utf-8');
        }
        this.headersSent = true;
        resolve({ status: this.statusCode, headers: headersMap, data: payload });
        return this;
      },
      send(payload) {
        this.headersSent = true;
        resolve({ status: this.statusCode, headers: headersMap, data: payload });
        return this;
      },
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: 404, headers: headersMap, data: { error: 'ROUTE_INTROUVABLE' } });
    });
  });
}

/**
 * Installe une doublure sur `globalThis.fetch` et retourne les appels capturés.
 */
function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body };
    calls.push(call);
    return handler(call);
  };
  return calls;
}

function makeJsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setQontoConfig(overrides) {
  const prev = { ...config.qonto };
  Object.assign(config.qonto, overrides);
  return () => Object.assign(config.qonto, prev);
}

test('Contrôle d’accès admin requis sur /api/admin/qonto/*', async () => {
  const unauth = await apiCall('/api/admin/qonto/status', { sid: null });
  assert.equal(unauth.status, 401);
  assert.equal(unauth.data.error, 'NON_AUTHENTIFIE');

  const forbidden = await apiCall('/api/admin/qonto/status', { sid: memberSid });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.data.error, 'INTERDIT');
});

test('GET /status non configuré et blocage 409 sur les routes d’action', async () => {
  const restore = setQontoConfig({ login: null, secret: null, iban: null, stagingToken: null });
  try {
    const statusRes = await apiCall('/api/admin/qonto/status');
    assert.equal(statusRes.status, 200);
    assert.deepEqual(statusRes.data, { configured: false });

    const actionRes = await apiCall('/api/admin/qonto/clients', {
      method: 'POST',
      body: { name: 'Acme' },
    });
    assert.equal(actionRes.status, 409);
    assert.equal(actionRes.data.error, 'QONTO_NON_CONFIGURE');
  } finally {
    restore();
  }
});

test('GET /status configuré vérifie Authorization: slug:secret et ne fuite aucun secret', async () => {
  const restore = setQontoConfig({
    login: 'cazalia-slug',
    secret: 'super-secret-key',
    iban: null,
    baseUrl: 'https://thirdparty-sandbox.staging.qonto.co/v2',
    stagingToken: 'staging-tok-123',
  });

  const calls = stubFetch((call) => {
    assert.equal(call.url, 'https://thirdparty-sandbox.staging.qonto.co/v2/organization');
    assert.equal(call.headers.Authorization, 'cazalia-slug:super-secret-key');
    assert.equal(call.headers['X-Qonto-Staging-Token'], 'staging-tok-123');
    return makeJsonResponse(200, {
      organization: {
        slug: 'cazalia-slug',
        legal_name: 'Cazalia SAS',
        bank_accounts: [{ iban: 'FR7616958000011234567890123', status: 'active' }],
      },
    });
  });

  try {
    const res = await apiCall('/api/admin/qonto/status');
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.deepEqual(res.data, {
      configured: true,
      organization_name: 'Cazalia SAS',
      iban: 'FR7616958000011234567890123',
      sandbox: true,
    });
    const serialized = JSON.stringify(res.data);
    assert.equal(serialized.includes('super-secret-key'), false);
    assert.equal(serialized.includes('staging-tok-123'), false);
  } finally {
    globalThis.fetch = origFetch;
    restore();
  }
});

test('Création client, création/envoi/suppression devis', async () => {
  const restore = setQontoConfig({
    login: 'cazalia-slug',
    secret: 'secret-123',
    iban: 'FR7616958000010000000000001',
    baseUrl: 'https://thirdparty.qonto.com/v2',
    stagingToken: null,
  });

  const calls = stubFetch((call) => {
    assert.equal(call.headers.Authorization, 'cazalia-slug:secret-123');
    if (call.method === 'POST' && call.url.endsWith('/clients')) {
      return makeJsonResponse(201, { client: { id: 'cli_1', name: 'Studio Nova' } });
    }
    if (call.method === 'POST' && call.url.endsWith('/client_quotes')) {
      return makeJsonResponse(201, { client_quote: { id: 'quo_1', status: 'draft' } });
    }
    if (call.method === 'POST' && call.url.endsWith('/client_quotes/quo_1/send')) {
      return makeJsonResponse(200, { client_quote: { id: 'quo_1', status: 'sent' } });
    }
    if (call.method === 'DELETE' && call.url.endsWith('/client_quotes/quo_1')) {
      return new Response(null, { status: 204 });
    }
    return makeJsonResponse(404, { message: 'Not found' });
  });

  try {
    const cli = await apiCall('/api/admin/qonto/clients', {
      method: 'POST',
      body: { name: 'Studio Nova', email: 'contact@studionova.fr' },
    });
    assert.equal(cli.status, 201);
    assert.equal(cli.data.client.id, 'cli_1');

    const quote = await apiCall('/api/admin/qonto/quotes', {
      method: 'POST',
      body: { client_id: 'cli_1', currency: 'EUR', items: [{ title: 'Bureau', unit_price: { value: '300.00', currency: 'EUR' } }] },
    });
    assert.equal(quote.status, 201);
    assert.equal(quote.data.client_quote.id, 'quo_1');

    const sent = await apiCall('/api/admin/qonto/quotes/quo_1/send', {
      method: 'POST',
      body: { send_to: ['contact@studionova.fr'] },
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.client_quote.status, 'sent');

    const deleted = await apiCall('/api/admin/qonto/quotes/quo_1', { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.data, { ok: true });

    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = origFetch;
    restore();
  }
});

test('Création/finalisation/envoi facture avec IBAN auto-résolu depuis /organization', async () => {
  const restore = setQontoConfig({
    login: 'cazalia-slug',
    secret: 'secret-123',
    iban: null,
    baseUrl: 'https://thirdparty.qonto.com/v2',
    stagingToken: null,
  });

  let createdInvoiceBody = null;
  const calls = stubFetch((call) => {
    assert.equal(call.headers.Authorization, 'cazalia-slug:secret-123');
    if (call.method === 'GET' && call.url.endsWith('/organization')) {
      return makeJsonResponse(200, {
        organization: {
          legal_name: 'Cazalia SAS',
          bank_accounts: [{ iban: 'FR7616958000019999999999999', status: 'active' }],
        },
      });
    }
    if (call.method === 'POST' && call.url.endsWith('/client_invoices')) {
      createdInvoiceBody = JSON.parse(call.body);
      return makeJsonResponse(201, { client_invoice: { id: 'inv_1', status: 'draft' } });
    }
    if (call.method === 'POST' && call.url.endsWith('/client_invoices/inv_1/finalize')) {
      return makeJsonResponse(200, { client_invoice: { id: 'inv_1', status: 'unpaid', attachment_id: 'att_1' } });
    }
    if (call.method === 'POST' && call.url.endsWith('/client_invoices/inv_1/send')) {
      return makeJsonResponse(200, { client_invoice: { id: 'inv_1', status: 'unpaid' } });
    }
    return makeJsonResponse(404, { message: 'Not found' });
  });

  try {
    const inv = await apiCall('/api/admin/qonto/invoices', {
      method: 'POST',
      body: {
        client_id: 'cli_1',
        currency: 'EUR',
        issue_date: '2026-12-16',
        due_date: '2027-01-15',
        items: [{ title: 'Abonnement Confort', quantity: '1', unit: 'mois', vat_rate: '0.2', unit_price: { value: '220.00', currency: 'EUR' } }],
      },
    });
    assert.equal(inv.status, 201);
    assert.equal(inv.data.client_invoice.id, 'inv_1');
    assert.equal(createdInvoiceBody.payment_methods.iban, 'FR7616958000019999999999999');

    const fin = await apiCall('/api/admin/qonto/invoices/inv_1/finalize', { method: 'POST' });
    assert.equal(fin.status, 200);
    assert.equal(fin.data.client_invoice.attachment_id, 'att_1');

    const sent = await apiCall('/api/admin/qonto/invoices/inv_1/send', {
      method: 'POST',
      body: { send_to: ['client@example.com'] },
    });
    assert.equal(sent.status, 200);
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = origFetch;
    restore();
  }
});

test('Proxy PDF /attachments/:id et remontée d’erreur HTTP Qonto', async () => {
  const restore = setQontoConfig({
    login: 'cazalia-slug',
    secret: 'secret-123',
    iban: 'FR7616958000010000000000001',
    baseUrl: 'https://thirdparty.qonto.com/v2',
    stagingToken: null,
  });

  const calls = stubFetch((call) => {
    if (call.url.endsWith('/attachments/att_1')) {
      return makeJsonResponse(200, {
        attachment: {
          id: 'att_1',
          file_name: 'facture-2026-001.pdf',
          file_content_type: 'application/pdf',
          url: 'https://s3.example.test/signed/facture.pdf',
        },
      });
    }
    if (call.url === 'https://s3.example.test/signed/facture.pdf') {
      // L'URL pré-signée ne doit jamais recevoir l'en-tête Authorization Qonto.
      assert.equal(call.headers.Authorization, undefined);
      return new Response('%PDF-1.4 mock', {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    }
    if (call.url.endsWith('/clients') && call.method === 'POST') {
      return makeJsonResponse(422, {
        errors: [{ code: 'invalid_vat', detail: 'Numéro de TVA invalide' }],
      });
    }
    return makeJsonResponse(404, { message: 'Introuvable' });
  });

  try {
    const pdfRes = await apiCall('/api/admin/qonto/attachments/att_1');
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(pdfRes.headers.get('content-disposition'), /facture-2026-001\.pdf/);
    assert.equal(pdfRes.data.toString('utf8'), '%PDF-1.4 mock');
    assert.equal(calls.length, 2);

    const errRes = await apiCall('/api/admin/qonto/clients', {
      method: 'POST',
      body: { name: 'Bad' },
    });
    assert.equal(errRes.status, 422);
    assert.equal(errRes.data.error, 'invalid_vat');
    assert.equal(errRes.data.message, 'Numéro de TVA invalide');
  } finally {
    globalThis.fetch = origFetch;
    restore();
  }
});

test('GET /member-reservations : recherche par email, filtrage from/to, exclusion des annulées (sans config Qonto)', async () => {
  const restore = setQontoConfig({ login: null, secret: null, iban: null, stagingToken: null });
  try {
    // Création d'un espace et de réservations sur plusieurs jours + une annulée.
    const spaceId = Number(
      db.prepare(
        `INSERT INTO spaces (name, kind, category, capacity, credits_per_hour, price_per_hour_cents)
         VALUES ('Salle Verrière', 'room', 'MEETING_ROOM', 8, 25, 2500)`
      ).run().lastInsertRowid
    );

    const insertRes = db.prepare(
      `INSERT INTO reservations (
         user_id, space_id, start_at, end_at, status, seats, tarif_type,
         price_cents, paid_cents, payment_method, payment_status, ref
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    // Hors période (avant from : 2026-06-14 14:00 Paris = 12:00Z)
    insertRes.run(
      memberId, spaceId, '2026-06-14T12:00:00.000Z', '2026-06-14T14:00:00.000Z',
      'confirmed', 1, 'heure', 5000, 5000, 'STRIPE_ONE_OFF', 'paid', 'CAZ-2026-0001'
    );
    // Dans la période (2026-06-15 00:30 Paris = 2026-06-14T22:30:00Z -> test borne début Paris)
    const r2Id = Number(insertRes.run(
      memberId, spaceId, '2026-06-14T22:30:00.000Z', '2026-06-15T00:30:00.000Z',
      'confirmed', 2, 'heure', 10000, 9000, 'STRIPE_ONE_OFF', 'paid', 'CAZ-2026-0002'
    ).lastInsertRowid);
    // Dans la période (2026-06-16 10:00 Paris = 08:00Z)
    const r3Id = Number(insertRes.run(
      memberId, spaceId, '2026-06-16T08:00:00.000Z', '2026-06-16T12:00:00.000Z',
      'confirmed', 1, 'demi_journee', 8000, 8000, 'FREE_ADMIN', 'free', 'CAZ-2026-0003'
    ).lastInsertRowid);
    // Annulée dans la période -> doit être exclue
    insertRes.run(
      memberId, spaceId, '2026-06-15T09:00:00.000Z', '2026-06-15T11:00:00.000Z',
      'cancelled', 1, 'heure', 5000, 0, 'STRIPE_ONE_OFF', 'refunded', 'CAZ-2026-0004'
    );
    // Hors période (après to : 2026-06-17 00:30 Paris = 2026-06-16T22:30:00Z -> test borne fin Paris)
    insertRes.run(
      memberId, spaceId, '2026-06-16T22:30:00.000Z', '2026-06-16T23:30:00.000Z',
      'confirmed', 1, 'heure', 2500, 2500, 'STRIPE_ONE_OFF', 'paid', 'CAZ-2026-0005'
    );

    // Contrôle d'accès admin
    const forbidden = await apiCall('/api/admin/qonto/member-reservations?email=member.qonto@cazalia.fr', { sid: memberSid });
    assert.equal(forbidden.status, 403);

    // Membre introuvable -> 200 { member: null, reservations: [] }
    const unknown = await apiCall('/api/admin/qonto/member-reservations?email=inconnu@cazalia.fr');
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.data, { member: null, reservations: [] });

    // Recherche par email (insensible à la casse) + filtrage from/to
    const res = await apiCall(
      '/api/admin/qonto/member-reservations?email=MEMBER.QONTO@CAZALIA.FR&from=2026-06-15&to=2026-06-16'
    );
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.member, {
      id: memberId,
      display_name: 'Membre Qonto',
      email: 'member.qonto@cazalia.fr',
    });
    assert.equal(res.data.reservations.length, 2);
    assert.deepEqual(
      res.data.reservations.map((r) => r.id),
      [r2Id, r3Id]
    );
    assert.deepEqual(res.data.reservations[0], {
      id: r2Id,
      ref: 'CAZ-2026-0002',
      space_id: spaceId,
      space_name: 'Salle Verrière',
      space_category: 'MEETING_ROOM',
      start_at: '2026-06-14T22:30:00.000Z',
      end_at: '2026-06-15T00:30:00.000Z',
      seats: 2,
      tarif_type: 'heure',
      price_cents: 10000,
      paid_cents: 9000,
      payment_method: 'STRIPE_ONE_OFF',
      payment_status: 'paid',
    });
  } finally {
    restore();
  }
});

test('syncUserToQonto : création puis mise à jour PATCH /v2/clients/:id, ignore admin et non-configuré', async () => {
  // 1. Qonto non configuré
  const restoreUnconf = setQontoConfig({ login: null, secret: null, iban: null, stagingToken: null });
  try {
    const unconf = await syncUserToQonto(memberId);
    assert.deepEqual(unconf, { synced: false, reason: 'QONTO_NON_CONFIGURE' });
  } finally {
    restoreUnconf();
  }

  const restore = setQontoConfig({
    login: 'cazalia-slug',
    secret: 'secret-123',
    iban: null,
    baseUrl: 'https://thirdparty.qonto.com/v2',
    stagingToken: null,
  });

  // Met à jour le profil du membre avec statut société / SIREN / TVA / adresse
  db.prepare(
    `UPDATE users SET client_type = 'company', siren = ?, company_name = ?, vat_number = ?, billing_address = ?, qonto_client_id = NULL WHERE id = ?`
  ).run('123456789', 'Atelier Lumière', 'FR12345678901', '10 rue de la Paix, 75002 Paris', memberId);

  const calls = stubFetch((call) => {
    if (call.method === 'GET' && call.url.includes('/clients')) {
      return makeJsonResponse(200, { clients: [] });
    }
    if (call.method === 'POST' && call.url.endsWith('/clients')) {
      return makeJsonResponse(201, { client: { id: 'qcli_created_1', name: 'Atelier Lumière' } });
    }
    if (call.method === 'PATCH' && call.url.endsWith('/clients/qcli_created_1')) {
      return makeJsonResponse(200, { client: { id: 'qcli_created_1', name: 'Atelier Lumière v2' } });
    }
    return makeJsonResponse(404, { message: 'Not found' });
  });

  try {
    // Admin ignoré (role !== 'member')
    const adminSkip = await syncUserToQonto(adminId);
    assert.deepEqual(adminSkip, { synced: false, reason: 'NON_MEMBRE' });
    assert.equal(calls.length, 0);

    // 1re synchro : GET /clients (vide) puis POST /clients -> sauvegarde qonto_client_id
    const first = await syncUserToQonto(memberId);
    assert.deepEqual(first, { synced: true, qontoClientId: 'qcli_created_1', action: 'created' });
    const saved = db.prepare('SELECT qonto_client_id FROM users WHERE id = ?').get(memberId);
    assert.equal(saved.qonto_client_id, 'qcli_created_1');

    const postBody = JSON.parse(calls[1].body);
    assert.deepEqual(postBody, {
      kind: 'company',
      name: 'Atelier Lumière',
      email: 'member.qonto@cazalia.fr',
      country_code: 'FR',
      currency: 'EUR',
      locale: 'fr',
      tax_identification_number: '123456789',
      vat_number: 'FR12345678901',
      address: '10 rue de la Paix',
      zip_code: '75002',
      city: 'Paris',
    });

    // 2e synchro : PATCH /clients/qcli_created_1 directement (sans GET /clients)
    db.prepare(`UPDATE users SET company_name = ? WHERE id = ?`).run('Atelier Lumière v2', memberId);
    const second = await syncUserToQonto(memberId);
    assert.deepEqual(second, { synced: true, qontoClientId: 'qcli_created_1', action: 'updated' });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].method, 'PATCH');
    assert.equal(calls[2].url, 'https://thirdparty.qonto.com/v2/clients/qcli_created_1');
    assert.equal(JSON.parse(calls[2].body).name, 'Atelier Lumière v2');
  } finally {
    globalThis.fetch = origFetch;
    restore();
  }
});

test('syncAllMembersToQonto et POST /api/admin/qonto/clients/sync', async () => {
  const restore = setQontoConfig({
    login: 'cazalia-slug',
    secret: 'secret-123',
    iban: null,
    baseUrl: 'https://thirdparty.qonto.com/v2',
    stagingToken: null,
  });

  // Ajoute un 2e membre sans qonto_client_id (retrouvé par email dans GET /clients)
  const member2Id = Number(
    db.prepare(
      `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
       VALUES ('member2.qonto@cazalia.fr', 'Second Membre', 'Second', 'Membre', '0600000003', 'h', 'member', 1)`
    ).run().lastInsertRowid
  );
  // Et un 3e membre dont la synchro échouera (HTTP 500)
  const member3Id = Number(
    db.prepare(
      `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified)
       VALUES ('member3.qonto@cazalia.fr', 'Troisième Membre', 'Troisième', 'Membre', '0600000004', 'h', 'member', 1)`
    ).run().lastInsertRowid
  );

  stubFetch((call) => {
    if (call.method === 'PATCH' && call.url.endsWith('/clients/qcli_created_1')) {
      return makeJsonResponse(200, { client: { id: 'qcli_created_1' } });
    }
    if (call.method === 'GET' && call.url.includes('member2.qonto%40cazalia.fr')) {
      return makeJsonResponse(200, {
        clients: [{ id: 'qcli_existing_2', email: 'member2.qonto@cazalia.fr' }],
      });
    }
    if (call.method === 'PATCH' && call.url.endsWith('/clients/qcli_existing_2')) {
      return makeJsonResponse(200, { client: { id: 'qcli_existing_2' } });
    }
    if (call.method === 'GET' && call.url.includes('member3.qonto%40cazalia.fr')) {
      return makeJsonResponse(500, { message: 'Qonto down' });
    }
    return makeJsonResponse(404, { message: 'Not found' });
  });

  try {
    const directRes = await syncAllMembersToQonto();
    assert.deepEqual(directRes, { total: 3, ok: 2, failed: 1 });

    // Vérifie que member2Id a bien enregistré l'ID trouvé via listClients
    const m2 = db.prepare('SELECT qonto_client_id FROM users WHERE id = ?').get(member2Id);
    assert.equal(m2.qonto_client_id, 'qcli_existing_2');

    // Vérifie la route HTTP admin POST /api/admin/qonto/clients/sync
    const routeRes = await apiCall('/api/admin/qonto/clients/sync', { method: 'POST' });
    assert.equal(routeRes.status, 200);
    assert.deepEqual(routeRes.data, { total: 3, ok: 2, failed: 1 });
  } finally {
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(member2Id, member3Id);
    globalThis.fetch = origFetch;
    restore();
  }
});

test('adminUpdateUser : validation client_type / siren et protection updateOwnProfile', () => {
  // Rejet d'un client_type invalide
  assert.throws(
    () => adminUpdateUser(memberId, { client_type: 'association' }),
    (err) => err.code === 'CHAMPS_INVALIDES'
  );

  // Rejet d'un SIREN invalide (ni 9 ni 14 chiffres)
  assert.throws(
    () => adminUpdateUser(memberId, { siren: '12345' }),
    (err) => err.code === 'SIREN_INVALIDE'
  );
  assert.throws(
    () => adminUpdateUser(memberId, { siren: '12345678A' }),
    (err) => err.code === 'SIREN_INVALIDE'
  );

  // Acceptation d'un SIREN (9 chiffres) ou SIRET (14 chiffres) avec espaces
  const updatedCompany = adminUpdateUser(memberId, {
    client_type: 'company',
    siren: '123 456 789 00012',
    company_name: 'Cazalia Studio SAS',
    vat_number: 'FR99123456789',
    billing_address: '5 avenue Jean Jaurès, 34000 Montpellier',
  });
  assert.equal(updatedCompany.client_type, 'company');
  assert.equal(updatedCompany.siren, '12345678900012');
  assert.equal(updatedCompany.company_name, 'Cazalia Studio SAS');
  assert.equal(updatedCompany.vat_number, 'FR99123456789');

  // L'utilisateur public (PATCH /auth/me -> updateOwnProfile) ne peut modifier ni client_type ni siren
  updateOwnProfile(memberId, {
    first_name: 'Membre',
    last_name: 'Qonto',
    email: 'member.qonto@cazalia.fr',
    phone: '0600000002',
    client_type: 'individual',
    siren: '999999999',
  });
  const afterOwn = db.prepare('SELECT client_type, siren FROM users WHERE id = ?').get(memberId);
  assert.equal(afterOwn.client_type, 'company');
  assert.equal(afterOwn.siren, '12345678900012');

  // Retour en particulier et remise à vide du SIREN
  const updatedIndiv = adminUpdateUser(memberId, { client_type: 'individual', siren: '' });
  assert.equal(updatedIndiv.client_type, 'individual');
  assert.equal(updatedIndiv.siren, null);
});

test('syncUserToQonto : mode individual (sans SIREN/TVA, noms depuis display_name, adresse libre)', async () => {
  const restore = setQontoConfig({
    login: 'cazalia-slug',
    secret: 'secret-123',
    iban: null,
    baseUrl: 'https://thirdparty.qonto.com/v2',
    stagingToken: null,
  });

  const indivId = Number(
    db.prepare(
      `INSERT INTO users (email, display_name, first_name, last_name, phone, password_hash, role, email_verified,
                          client_type, siren, company_name, vat_number, billing_address)
       VALUES ('indiv.qonto@cazalia.fr', 'Claire Martin', NULL, NULL, '0600000009', 'h', 'member', 1,
               'individual', '123456789', 'Entreprise Ignorée', 'FR11111111111', 'Lieu-dit Les Vignes')`
    ).run().lastInsertRowid
  );

  const calls = stubFetch((call) => {
    if (call.method === 'GET' && call.url.includes('/clients')) {
      return makeJsonResponse(200, { clients: [] });
    }
    if (call.method === 'POST' && call.url.endsWith('/clients')) {
      return makeJsonResponse(201, { client: { id: 'qcli_indiv_1' } });
    }
    return makeJsonResponse(404, { message: 'Not found' });
  });

  try {
    const res = await syncUserToQonto(indivId);
    assert.deepEqual(res, { synced: true, qontoClientId: 'qcli_indiv_1', action: 'created' });
    const postBody = JSON.parse(calls[1].body);
    assert.deepEqual(postBody, {
      kind: 'individual',
      email: 'indiv.qonto@cazalia.fr',
      country_code: 'FR',
      currency: 'EUR',
      locale: 'fr',
      first_name: 'Claire',
      last_name: 'Martin',
      address: 'Lieu-dit Les Vignes',
    });
    assert.equal('tax_identification_number' in postBody, false);
    assert.equal('vat_number' in postBody, false);
  } finally {
    db.prepare('DELETE FROM users WHERE id = ?').run(indivId);
    globalThis.fetch = origFetch;
    restore();
  }
});
