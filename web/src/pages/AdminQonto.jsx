import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, msg } from '../api.js';
import { useToast } from '../components/Toast.jsx';
import { useIsMobile } from '../mobile-admin/useIsMobile.js';
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconDownload,
  IconFileText,
  IconMail,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconUserPlus,
  IconUsers,
  IconX,
} from '../components/Icons.jsx';

const VAT_OPTIONS = [
  { value: '0', label: '0 % (TVA non applicable, art. 293 B du CGI)' },
  { value: '0.1', label: '10 %' },
  { value: '0.2', label: '20 %' },
];

const DEFAULT_NOTES = 'TVA non applicable, art. 293 B du CGI.';

const QUOTE_STATUS = {
  draft: { label: 'Brouillon', cls: 'grey' },
  pending_approval: { label: 'En attente', cls: 'amber' },
  accepted: { label: 'Accepté', cls: 'green' },
  declined: { label: 'Refusé', cls: 'red' },
  expired: { label: 'Expiré', cls: 'red' },
  converted: { label: 'Converti', cls: 'green' },
};

const INVOICE_STATUS = {
  draft: { label: 'Brouillon', cls: 'grey' },
  unpaid: { label: 'À payer', cls: 'amber' },
  pending: { label: 'En attente', cls: 'amber' },
  paid: { label: 'Payée', cls: 'green' },
  overdue: { label: 'En retard', cls: 'red' },
  canceled: { label: 'Annulée', cls: 'red' },
  cancelled: { label: 'Annulée', cls: 'red' },
};

function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('fr-FR');
}

function fmtEur(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function extractAmountValue(val) {
  if (val == null) return null;
  if (typeof val === 'object' && val.value != null) return Number(val.value);
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function computeItemsTotals(items = []) {
  let totalHt = 0;
  let totalVat = 0;
  for (const item of items) {
    const qty = Number(item.quantity) || 0;
    const price = extractAmountValue(item.unit_price) ?? 0;
    const rate = normalizeVatRateNum(item.vat_rate);
    const ht = qty * price;
    totalHt += ht;
    totalVat += ht * rate;
  }
  return { totalHt, totalVat, totalTtc: totalHt + totalVat };
}

function fmtDocTotalTtc(doc) {
  if (doc?.total_amount_cents != null) {
    return fmtEur(Number(doc.total_amount_cents) / 100);
  }
  const direct = extractAmountValue(doc?.total_amount);
  if (direct != null) return fmtEur(direct);
  if (Array.isArray(doc?.items) && doc.items.length > 0) {
    return fmtEur(computeItemsTotals(doc.items).totalTtc);
  }
  return '—';
}

function normalizeVatRateStr(raw) {
  if (raw == null || raw === '') return '0';
  const s = String(raw).replace('%', '').trim();
  const n = Number(s);
  if (!Number.isFinite(n) || n === 0) return '0';
  if (n === 10 || n === 0.1) return '0.1';
  if (n === 20 || n === 0.2) return '0.2';
  return String(n > 1 ? n / 100 : n);
}

function normalizeVatRateNum(raw) {
  const s = normalizeVatRateStr(raw);
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function newEmptyLine() {
  return {
    title: '',
    description: '',
    quantity: '1',
    unit_price: '',
    vat_rate: '0',
  };
}

function isLineBlank(it) {
  return (
    !it?.title?.trim() &&
    !it?.description?.trim() &&
    (it?.unit_price === '' || it?.unit_price == null)
  );
}

function fmtReservationParts(r) {
  const start = r?.start_at ? new Date(r.start_at) : null;
  const end = r?.end_at ? new Date(r.end_at) : null;
  const validStart = start && !Number.isNaN(start.getTime());
  const validEnd = end && !Number.isNaN(end.getTime());
  const dateFormatee = validStart
    ? start.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })
    : '—';
  const heureDebut = validStart
    ? start.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' })
    : '—';
  const heureFin = validEnd
    ? end.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' })
    : '—';
  return { dateFormatee, heureDebut, heureFin };
}

function reservationToLine(r) {
  const { dateFormatee, heureDebut, heureFin } = fmtReservationParts(r);
  return {
    title: `${r.space_name} — ${dateFormatee} (${heureDebut}–${heureFin})`,
    description: `Réf. ${r.ref || '#' + r.id} · ${r.seats || 1} poste(s)`,
    quantity: '1',
    unit_price: (((r.paid_cents ?? r.price_cents) || 0) / 100).toFixed(2),
    vat_rate: '0',
  };
}

function getClientName(doc, clientsById) {
  if (doc?.client?.name) return doc.client.name;
  const cid = doc?.client_id || doc?.client?.id;
  if (cid && clientsById[cid]) return clientsById[cid].name || clientsById[cid].email || 'Client';
  return '—';
}

function StatusBadge({ status, map }) {
  const info = map[status] || { label: status || '—', cls: 'grey' };
  const style =
    info.cls === 'amber'
      ? { background: 'rgba(180, 83, 9, 0.14)', color: 'var(--amber)' }
      : undefined;
  return (
    <span className={`badge ${info.cls === 'amber' ? '' : info.cls}`} style={style}>
      {info.label}
    </span>
  );
}

export default function AdminQonto() {
  const { toast } = useToast();
  const isMobile = useIsMobile();

  const [statusLoading, setStatusLoading] = useState(true);
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);

  const [tab, setTab] = useState('quotes');
  const [dataLoading, setDataLoading] = useState(false);
  const [quotes, setQuotes] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [clients, setClients] = useState([]);
  const [members, setMembers] = useState([]);
  const [search, setSearch] = useState('');

  const [busyKey, setBusyKey] = useState(null);
  const [syncingClients, setSyncingClients] = useState(false);

  // Modales création Devis / Facture et Client Qonto
  const [docModal, setDocModal] = useState(null); // null | { kind: 'quote' | 'invoice', ... }
  const [clientModalOpen, setClientModalOpen] = useState(false);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const res = await api.get('/admin/qonto/status');
      setStatus(res);
    } catch (err) {
      setStatusError(msg(err.code, err.serverMessage));
      setStatus({ configured: false });
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadQontoData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [qRes, iRes, cRes, mRes] = await Promise.all([
        api.get('/admin/qonto/quotes').catch(() => ({ quotes: [] })),
        api.get('/admin/qonto/invoices').catch(() => ({ invoices: [] })),
        api.get('/admin/qonto/clients').catch(() => ({ clients: [] })),
        api.get('/admin/members').catch(() => ({ members: [] })),
      ]);
      setQuotes(Array.isArray(qRes) ? qRes : qRes?.quotes || []);
      setInvoices(Array.isArray(iRes) ? iRes : iRes?.invoices || []);
      setClients(Array.isArray(cRes) ? cRes : cRes?.clients || []);
      setMembers(Array.isArray(mRes) ? mRes : mRes?.members || []);
    } catch (err) {
      toast.error('Chargement Qonto impossible', msg(err.code, err.serverMessage));
    } finally {
      setDataLoading(false);
    }
  }, [toast]);

  const handleSyncClients = async () => {
    setSyncingClients(true);
    try {
      const res = await api.post('/admin/qonto/clients/sync', {});
      const okCount = res?.ok ?? 0;
      const totalCount = res?.total ?? okCount;
      toast.ok(`${okCount} / ${totalCount} membre(s) synchronisé(s)`);
      await loadQontoData();
    } catch (err) {
      toast.error('Synchronisation impossible', msg(err.code, err.serverMessage));
    } finally {
      setSyncingClients(false);
    }
  };

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (status?.configured) {
      loadQontoData();
    }
  }, [status?.configured, loadQontoData]);

  const clientsById = useMemo(() => {
    const map = {};
    for (const c of clients) {
      if (c?.id) map[c.id] = c;
    }
    return map;
  }, [clients]);

  const filteredQuotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return quotes;
    return quotes.filter((item) => {
      const num = (item.quote_number || item.number || '').toLowerCase();
      const client = getClientName(item, clientsById).toLowerCase();
      return num.includes(q) || client.includes(q);
    });
  }, [quotes, search, clientsById]);

  const filteredInvoices = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return invoices;
    return invoices.filter((item) => {
      const num = (item.invoice_number || item.number || '').toLowerCase();
      const client = getClientName(item, clientsById).toLowerCase();
      return num.includes(q) || client.includes(q);
    });
  }, [invoices, search, clientsById]);

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter((c) => {
      const name = (c.name || `${c.first_name || ''} ${c.last_name || ''}`).toLowerCase();
      const email = (c.email || '').toLowerCase();
      return name.includes(q) || email.includes(q);
    });
  }, [clients, search]);

  const openPdf = (doc) => {
    if (!doc?.attachment_id) return;
    window.open(`/api/admin/qonto/attachments/${encodeURIComponent(doc.attachment_id)}`, '_blank', 'noopener');
  };

  const handleSendQuote = async (q) => {
    setBusyKey(`quote-send-${q.id}`);
    try {
      await api.post(`/admin/qonto/quotes/${encodeURIComponent(q.id)}/send`);
      toast.ok('Devis envoyé par e-mail');
      await loadQontoData();
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code, err.serverMessage));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteQuote = async (q) => {
    if (!window.confirm(`Supprimer le brouillon de devis ${q.quote_number || q.number || ''} ?`)) return;
    setBusyKey(`quote-del-${q.id}`);
    try {
      await api.del(`/admin/qonto/quotes/${encodeURIComponent(q.id)}`);
      toast.ok('Brouillon de devis supprimé');
      await loadQontoData();
    } catch (err) {
      toast.error('Suppression impossible', msg(err.code, err.serverMessage));
    } finally {
      setBusyKey(null);
    }
  };

  const handleConvertQuote = (q) => {
    const mappedItems = Array.isArray(q.items) && q.items.length > 0
      ? q.items.map((it) => ({
          title: it.title || '',
          description: it.description || '',
          quantity: String(it.quantity ?? 1),
          unit_price: String(extractAmountValue(it.unit_price) ?? ''),
          vat_rate: normalizeVatRateStr(it.vat_rate),
        }))
      : [newEmptyLine()];

    setDocModal({
      kind: 'invoice',
      quote_id: q.id,
      quote_number: q.quote_number || q.number || '',
      client_id: q.client_id || q.client?.id || '',
      issue_date: todayISO(0),
      due_date: todayISO(30),
      items: mappedItems,
      notes: q.terms_and_conditions || DEFAULT_NOTES,
    });
  };

  const handleFinalizeInvoice = async (inv) => {
    setBusyKey(`inv-fin-${inv.id}`);
    try {
      await api.post(`/admin/qonto/invoices/${encodeURIComponent(inv.id)}/finalize`);
      toast.ok('Facture finalisée');
      await loadQontoData();
    } catch (err) {
      toast.error('Finalisation impossible', msg(err.code, err.serverMessage));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendInvoice = async (inv) => {
    setBusyKey(`inv-send-${inv.id}`);
    try {
      await api.post(`/admin/qonto/invoices/${encodeURIComponent(inv.id)}/send`);
      toast.ok('Facture envoyée par e-mail');
      await loadQontoData();
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code, err.serverMessage));
    } finally {
      setBusyKey(null);
    }
  };

  const openNewQuote = () => {
    setDocModal({
      kind: 'quote',
      client_id: '',
      issue_date: todayISO(0),
      expiry_date: todayISO(30),
      items: [newEmptyLine()],
      notes: DEFAULT_NOTES,
    });
  };

  const openNewInvoice = () => {
    setDocModal({
      kind: 'invoice',
      client_id: '',
      issue_date: todayISO(0),
      due_date: todayISO(30),
      items: [newEmptyLine()],
      notes: DEFAULT_NOTES,
    });
  };

  const orgName =
    status?.organization?.legal_name ||
    status?.organization?.name ||
    status?.organization_name ||
    'Organisation Qonto connectée';
  const orgIban =
    status?.iban ||
    status?.organization?.bank_accounts?.[0]?.iban ||
    '';

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Facturation Qonto</h1>
          <p className="muted" style={{ margin: 0 }}>
            Devis, factures et clients synchronisés avec votre compte Qonto.
          </p>
        </div>
        {status?.configured && (
          <div className="crm-header-actions">
            <button
              type="button"
              className="outline"
              onClick={loadQontoData}
              disabled={dataLoading}
              title="Rafraîchir les données Qonto"
            >
              <IconRefresh size={15} /> {dataLoading ? 'Actualisation…' : 'Actualiser'}
            </button>
            <button type="button" onClick={() => setClientModalOpen(true)}>
              <IconUserPlus size={15} /> Nouveau client
            </button>
            <button type="button" onClick={openNewQuote}>
              <IconPlus size={15} /> Nouveau devis
            </button>
            <button type="button" onClick={openNewInvoice}>
              <IconPlus size={15} /> Nouvelle facture
            </button>
          </div>
        )}
      </div>

      {statusLoading ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>Vérification de la connexion Qonto…</p>
        </div>
      ) : !status?.configured ? (
        <div className="card">
          <div className="alert error" style={{ marginTop: 0, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
            <IconAlertTriangle size={18} style={{ marginTop: 2 }} />
            <div>
              <strong>Intégration Qonto non configurée</strong>
              {statusError && (
                <div style={{ marginTop: 4, fontSize: 13 }}>{statusError}</div>
              )}
              <p style={{ margin: '8px 0 6px' }}>
                Ajoutez les variables suivantes dans le fichier <code>.env</code> du serveur :
              </p>
              <ul style={{ margin: '4px 0 8px', paddingLeft: 20 }}>
                <li><code>QONTO_API_LOGIN</code> (identifiant / slug d&apos;organisation Qonto)</li>
                <li><code>QONTO_API_SECRET</code> (clé secrète API)</li>
                <li><code>QONTO_IBAN</code> (optionnel : IBAN du compte à utiliser par défaut)</li>
              </ul>
              <p style={{ margin: 0 }}>
                Vous pouvez récupérer ces identifiants dans votre espace Qonto :{' '}
                <strong>Paramètres → Intégrations et partenariats → Clé API</strong>.
              </p>
            </div>
          </div>
          <button type="button" className="outline" onClick={loadStatus}>
            <IconRefresh size={15} /> Réessayer la connexion
          </button>
        </div>
      ) : (
        <>
          {/* Bandeau organisation connectée */}
          <div
            className="card"
            style={{
              marginBottom: 16,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '14px 18px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span className="badge green" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <IconCheckCircle size={13} /> Qonto connecté
              </span>
              <strong>{orgName}</strong>
              {orgIban && (
                <span className="chip" style={{ fontFamily: 'monospace', fontSize: 12 }}>
                  IBAN : {orgIban}
                </span>
              )}
            </div>
            <div className="muted" style={{ fontSize: 13 }}>
              {quotes.length} devis · {invoices.length} facture(s) · {clients.length} client(s)
            </div>
          </div>

          {/* Onglets */}
          <div className="crm-tabs" role="tablist" aria-label="Sections facturation Qonto">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'quotes'}
              className={`crm-tab-btn ${tab === 'quotes' ? 'active' : ''}`}
              onClick={() => setTab('quotes')}
            >
              <IconFileText size={15} /> Devis ({quotes.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'invoices'}
              className={`crm-tab-btn ${tab === 'invoices' ? 'active' : ''}`}
              onClick={() => setTab('invoices')}
            >
              <IconFileText size={15} /> Factures ({invoices.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'clients'}
              className={`crm-tab-btn ${tab === 'clients' ? 'active' : ''}`}
              onClick={() => setTab('clients')}
            >
              <IconUsers size={15} /> Clients Qonto ({clients.length})
            </button>
          </div>

          {/* Barre de recherche + bouton d'action contextuel */}
          <div className="crm-toolbar" style={{ marginBottom: 14 }}>
            <div className="crm-toolbar-row" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <div className="crm-search-box">
                <IconSearch size={15} className="crm-search-icon" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    tab === 'clients'
                      ? 'Rechercher un client par nom ou e-mail…'
                      : 'Rechercher par numéro ou client…'
                  }
                />
              </div>
              {tab === 'quotes' && (
                <button type="button" onClick={openNewQuote}>
                  <IconPlus size={15} /> Nouveau devis
                </button>
              )}
              {tab === 'invoices' && (
                <button type="button" onClick={openNewInvoice}>
                  <IconPlus size={15} /> Nouvelle facture
                </button>
              )}
              {tab === 'clients' && (
                <>
                  <button
                    type="button"
                    className="outline"
                    onClick={handleSyncClients}
                    disabled={syncingClients}
                  >
                    <IconRefresh size={15} /> {syncingClients ? 'Synchronisation…' : 'Synchroniser les membres'}
                  </button>
                  <button type="button" onClick={() => setClientModalOpen(true)}>
                    <IconUserPlus size={15} /> Nouveau client
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Contenu onglet Devis */}
          {tab === 'quotes' && (
            <div className="card">
              {dataLoading && quotes.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>Chargement des devis…</p>
              ) : filteredQuotes.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Aucun devis trouvé. Cliquez sur « + Nouveau devis » pour en créer un.
                </p>
              ) : isMobile ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {filteredQuotes.map((q) => (
                    <div
                      key={q.id}
                      style={{
                        border: '1px solid var(--line)',
                        borderRadius: 12,
                        padding: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong>{q.quote_number || q.number || 'Devis'}</strong>
                        <StatusBadge status={q.status} map={QUOTE_STATUS} />
                      </div>
                      <div style={{ fontSize: 14 }}>{getClientName(q, clientsById)}</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }} className="muted">
                        <span>Échéance : {fmtDate(q.expiry_date)}</span>
                        <strong style={{ color: 'var(--ink)' }}>{fmtDocTotalTtc(q)}</strong>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                        <button
                          type="button"
                          className="outline small"
                          onClick={() => handleSendQuote(q)}
                          disabled={busyKey === `quote-send-${q.id}`}
                        >
                          <IconMail size={14} /> Envoyer
                        </button>
                        <button
                          type="button"
                          className="outline small"
                          onClick={() => handleConvertQuote(q)}
                        >
                          Convertir en facture
                        </button>
                        {q.attachment_id && (
                          <button type="button" className="outline small" onClick={() => openPdf(q)}>
                            <IconDownload size={14} /> PDF
                          </button>
                        )}
                        {q.status === 'draft' && (
                          <button
                            type="button"
                            className="danger small"
                            onClick={() => handleDeleteQuote(q)}
                            disabled={busyKey === `quote-del-${q.id}`}
                          >
                            <IconTrash size={14} /> Supprimer
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Statut</th>
                        <th>Numéro</th>
                        <th>Client</th>
                        <th>Montant TTC</th>
                        <th>Échéance</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredQuotes.map((q) => (
                        <tr key={q.id}>
                          <td><StatusBadge status={q.status} map={QUOTE_STATUS} /></td>
                          <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {q.quote_number || q.number || '—'}
                          </td>
                          <td>{getClientName(q, clientsById)}</td>
                          <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{fmtDocTotalTtc(q)}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(q.expiry_date)}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              <button
                                type="button"
                                className="outline small"
                                onClick={() => handleSendQuote(q)}
                                disabled={busyKey === `quote-send-${q.id}`}
                                title="Envoyer par e-mail"
                              >
                                <IconMail size={14} /> Envoyer
                              </button>
                              <button
                                type="button"
                                className="outline small"
                                onClick={() => handleConvertQuote(q)}
                                title="Convertir ce devis en facture"
                              >
                                Convertir en facture
                              </button>
                              {q.attachment_id && (
                                <button
                                  type="button"
                                  className="outline small"
                                  onClick={() => openPdf(q)}
                                  title="Télécharger le PDF"
                                >
                                  <IconDownload size={14} /> PDF
                                </button>
                              )}
                              {q.status === 'draft' && (
                                <button
                                  type="button"
                                  className="danger small"
                                  onClick={() => handleDeleteQuote(q)}
                                  disabled={busyKey === `quote-del-${q.id}`}
                                  title="Supprimer ce brouillon"
                                >
                                  <IconTrash size={14} /> Supprimer
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Contenu onglet Factures */}
          {tab === 'invoices' && (
            <div className="card">
              {dataLoading && invoices.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>Chargement des factures…</p>
              ) : filteredInvoices.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Aucune facture trouvée. Cliquez sur « + Nouvelle facture » pour en créer une.
                </p>
              ) : isMobile ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {filteredInvoices.map((inv) => (
                    <div
                      key={inv.id}
                      style={{
                        border: '1px solid var(--line)',
                        borderRadius: 12,
                        padding: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong>{inv.invoice_number || inv.number || 'Facture'}</strong>
                        <StatusBadge status={inv.status} map={INVOICE_STATUS} />
                      </div>
                      <div style={{ fontSize: 14 }}>{getClientName(inv, clientsById)}</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }} className="muted">
                        <span>Échéance : {fmtDate(inv.due_date)}</span>
                        <strong style={{ color: 'var(--ink)' }}>{fmtDocTotalTtc(inv)}</strong>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                        {inv.status === 'draft' && (
                          <button
                            type="button"
                            className="small"
                            onClick={() => handleFinalizeInvoice(inv)}
                            disabled={busyKey === `inv-fin-${inv.id}`}
                          >
                            <IconCheckCircle size={14} /> Finaliser
                          </button>
                        )}
                        {inv.status !== 'draft' && (
                          <button
                            type="button"
                            className="outline small"
                            onClick={() => handleSendInvoice(inv)}
                            disabled={busyKey === `inv-send-${inv.id}`}
                          >
                            <IconMail size={14} /> Envoyer
                          </button>
                        )}
                        {inv.attachment_id && (
                          <button type="button" className="outline small" onClick={() => openPdf(inv)}>
                            <IconDownload size={14} /> PDF
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Statut</th>
                        <th>Numéro</th>
                        <th>Client</th>
                        <th>Montant TTC</th>
                        <th>Échéance</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredInvoices.map((inv) => (
                        <tr key={inv.id}>
                          <td><StatusBadge status={inv.status} map={INVOICE_STATUS} /></td>
                          <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {inv.invoice_number || inv.number || '—'}
                          </td>
                          <td>{getClientName(inv, clientsById)}</td>
                          <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{fmtDocTotalTtc(inv)}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(inv.due_date)}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              {inv.status === 'draft' && (
                                <button
                                  type="button"
                                  className="small"
                                  onClick={() => handleFinalizeInvoice(inv)}
                                  disabled={busyKey === `inv-fin-${inv.id}`}
                                >
                                  <IconCheckCircle size={14} /> Finaliser
                                </button>
                              )}
                              {inv.status !== 'draft' && (
                                <button
                                  type="button"
                                  className="outline small"
                                  onClick={() => handleSendInvoice(inv)}
                                  disabled={busyKey === `inv-send-${inv.id}`}
                                  title="Envoyer par e-mail"
                                >
                                  <IconMail size={14} /> Envoyer
                                </button>
                              )}
                              {inv.attachment_id && (
                                <button
                                  type="button"
                                  className="outline small"
                                  onClick={() => openPdf(inv)}
                                  title="Télécharger le PDF"
                                >
                                  <IconDownload size={14} /> PDF
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Contenu onglet Clients Qonto */}
          {tab === 'clients' && (
            <div className="card">
              {dataLoading && clients.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>Chargement des clients Qonto…</p>
              ) : filteredClients.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Aucun client Qonto trouvé. Cliquez sur « + Nouveau client » pour en créer un.
                </p>
              ) : isMobile ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {filteredClients.map((c) => {
                    const addr = c.billing_address || c;
                    return (
                      <div
                        key={c.id}
                        style={{
                          border: '1px solid var(--line)',
                          borderRadius: 12,
                          padding: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <strong>{c.name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Client'}</strong>
                          <span className="chip">{c.type === 'individual' ? 'Particulier' : 'Société'}</span>
                        </div>
                        <div className="muted" style={{ fontSize: 13 }}>{c.email || '—'}</div>
                        {(addr.city || addr.zip_code) && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {[addr.zip_code, addr.city, addr.country_code].filter(Boolean).join(' ')}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Nom / Raison sociale</th>
                        <th>Type</th>
                        <th>E-mail</th>
                        <th>Ville</th>
                        <th>N° TVA</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredClients.map((c) => {
                        const addr = c.billing_address || c;
                        return (
                          <tr key={c.id}>
                            <td style={{ fontWeight: 600 }}>
                              {c.name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || '—'}
                            </td>
                            <td>
                              <span className="chip">
                                {c.type === 'individual' ? 'Particulier' : 'Société'}
                              </span>
                            </td>
                            <td>{c.email || '—'}</td>
                            <td>{[addr.zip_code, addr.city].filter(Boolean).join(' ') || '—'}</td>
                            <td>{c.vat_number || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Modale création Devis / Facture */}
      {docModal && (
        <DocumentFormModal
          initial={docModal}
          clients={clients}
          members={members}
          onClose={() => setDocModal(null)}
          onOpenNewClient={() => setClientModalOpen(true)}
          onCreated={async (kind) => {
            setDocModal(null);
            setTab(kind === 'quote' ? 'quotes' : 'invoices');
            await loadQontoData();
          }}
        />
      )}

      {/* Modale création Client Qonto (libre ou depuis membre/prospect Cazalia) */}
      {clientModalOpen && (
        <ClientFormModal
          onClose={() => setClientModalOpen(false)}
          onCreated={async (createdClient) => {
            setClientModalOpen(false);
            await loadQontoData();
            if (createdClient?.id && docModal) {
              setDocModal((prev) => (prev ? { ...prev, client_id: createdClient.id } : prev));
            }
          }}
        />
      )}
    </div>
  );
}

function DocumentFormModal({ initial, clients, members = [], onClose, onOpenNewClient, onCreated }) {
  const { toast } = useToast();
  const isQuote = initial.kind === 'quote';

  const [clientId, setClientId] = useState(initial.client_id || '');
  const [importFrom, setImportFrom] = useState('');
  const [importTo, setImportTo] = useState('');
  const [importingPeriod, setImportingPeriod] = useState(false);
  const [loadingManualRes, setLoadingManualRes] = useState(false);
  const [manualReservations, setManualReservations] = useState(null);
  const [checkedResIds, setCheckedResIds] = useState([]);
  const [importError, setImportError] = useState(null);

  const [issueDate, setIssueDate] = useState(initial.issue_date || todayISO(0));
  const [dueOrExpiryDate, setDueOrExpiryDate] = useState(
    isQuote ? initial.expiry_date || todayISO(30) : initial.due_date || todayISO(30),
  );
  const [items, setItems] = useState(initial.items?.length ? initial.items : [newEmptyLine()]);
  const [notes, setNotes] = useState(initial.notes ?? DEFAULT_NOTES);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!clientId && initial.client_id) {
      setClientId(initial.client_id);
    }
  }, [initial.client_id, clientId]);

  // Déduit automatiquement le membre Cazalia associé au client Qonto sélectionné
  const matchedMember = useMemo(() => {
    if (!clientId) return null;
    const selectedQontoClient = clients.find((c) => String(c.id) === String(clientId));
    if (!selectedQontoClient) return null;
    const clientEmail = selectedQontoClient.email?.trim().toLowerCase();
    return (
      members.find(
        (m) =>
          (m.qonto_client_id && String(m.qonto_client_id) === String(selectedQontoClient.id)) ||
          (m.email && clientEmail && m.email.trim().toLowerCase() === clientEmail),
      ) || null
    );
  }, [clientId, clients, members]);

  const selectedMemberId = matchedMember ? String(matchedMember.id) : '';

  useEffect(() => {
    setManualReservations(null);
    setCheckedResIds([]);
    setImportError(null);
  }, [clientId]);

  const appendImportedLines = (newLines) => {
    if (!newLines.length) return;
    setItems((prev) => {
      if (prev.length === 1 && isLineBlank(prev[0])) {
        return newLines;
      }
      return [...prev, ...newLines];
    });
  };

  const handleImportPeriod = async () => {
    if (!selectedMemberId) return;
    setImportError(null);
    setImportingPeriod(true);
    try {
      const params = new URLSearchParams({ user_id: selectedMemberId });
      if (importFrom) params.set('from', importFrom);
      if (importTo) params.set('to', importTo);
      const res = await api.get(`/admin/qonto/member-reservations?${params.toString()}`);
      const list = Array.isArray(res?.reservations) ? res.reservations : [];
      if (list.length === 0) {
        setImportError('Aucune réservation trouvée sur cette période.');
        return;
      }
      appendImportedLines(list.map(reservationToLine));
      toast.ok(`${list.length} réservation(s) importée(s)`);
    } catch (err) {
      setImportError(msg(err.code, err.serverMessage));
    } finally {
      setImportingPeriod(false);
    }
  };

  const handleLoadManualReservations = async () => {
    if (!selectedMemberId) return;
    setImportError(null);
    setLoadingManualRes(true);
    try {
      const params = new URLSearchParams({ user_id: selectedMemberId });
      const res = await api.get(`/admin/qonto/member-reservations?${params.toString()}`);
      const list = Array.isArray(res?.reservations) ? res.reservations : [];
      setManualReservations(list);
      setCheckedResIds([]);
    } catch (err) {
      setImportError(msg(err.code, err.serverMessage));
    } finally {
      setLoadingManualRes(false);
    }
  };

  const toggleCheckedRes = (resId) => {
    setCheckedResIds((prev) =>
      prev.includes(resId) ? prev.filter((id) => id !== resId) : [...prev, resId],
    );
  };

  const handleAddCheckedReservations = () => {
    if (!manualReservations?.length || checkedResIds.length === 0) return;
    const selected = manualReservations.filter((r) => checkedResIds.includes(r.id));
    appendImportedLines(selected.map(reservationToLine));
    toast.ok(`${selected.length} réservation(s) ajoutée(s)`);
    setManualReservations(null);
    setCheckedResIds([]);
  };

  const totals = useMemo(() => computeItemsTotals(items), [items]);

  const updateItem = (idx, field, value) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [field]: value } : it)));
  };

  const addLine = () => setItems((prev) => [...prev, newEmptyLine()]);
  const removeLine = (idx) => {
    setItems((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    if (!clientId) {
      setError('Veuillez sélectionner un client Qonto.');
      return;
    }
    const cleanItems = items
      .filter((it) => it.title.trim() !== '')
      .map((it) => ({
        title: it.title.trim(),
        description: it.description.trim() || undefined,
        quantity: Number(it.quantity) || 1,
        unit_price: Number(it.unit_price) || 0,
        vat_rate: it.vat_rate || '0',
      }));

    if (cleanItems.length === 0) {
      setError('Ajoutez au moins une ligne avec un libellé.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        client_id: clientId,
        issue_date: issueDate,
        currency: 'EUR',
        items: cleanItems,
        terms_and_conditions: notes.trim() || undefined,
      };
      if (isQuote) {
        payload.expiry_date = dueOrExpiryDate;
        await api.post('/admin/qonto/quotes', payload);
        toast.ok('Devis créé sur Qonto');
      } else {
        payload.due_date = dueOrExpiryDate;
        if (initial.quote_id) payload.quote_id = initial.quote_id;
        await api.post('/admin/qonto/invoices', payload);
        toast.ok('Facture créée (brouillon) sur Qonto');
      }
      await onCreated(initial.kind);
    } catch (err) {
      setError(msg(err.code, err.serverMessage));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal"
        style={{ maxWidth: 760, width: '95vw', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <h2 style={{ margin: 0 }}>
            {isQuote
              ? 'Nouveau devis Qonto'
              : initial.quote_id
                ? `Convertir le devis ${initial.quote_number || ''} en facture`
                : 'Nouvelle facture Qonto'}
          </h2>
          <button
            type="button"
            className="outline small"
            style={{ padding: '6px 8px' }}
            onClick={onClose}
            disabled={saving}
            aria-label="Fermer"
          >
            <IconX size={16} />
          </button>
        </div>

        {error && <div className="alert error" style={{ marginTop: 0 }}>{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label style={{ margin: 0 }}>Client</label>
              <button
                type="button"
                className="section-link"
                style={{ fontSize: 12 }}
                onClick={onOpenNewClient}
              >
                + Créer un client rapide
              </button>
            </div>
            <select
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              required
            >
              <option value="">-- Sélectionner un client --</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name || `${c.first_name || ''} ${c.last_name || ''}`.trim()} {c.email ? `(${c.email})` : ''}
                </option>
              ))}
            </select>
          </div>

          {selectedMemberId && (
            <div
              style={{
                border: '1px solid var(--line)',
                borderRadius: 10,
                padding: 12,
                marginBottom: 14,
                background: 'rgba(64, 86, 106, 0.04)',
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
                Importer des réservations du client
              </div>

              {importError && (
                <div className="alert error" style={{ marginTop: 0, marginBottom: 8, padding: '8px 10px', fontSize: 13 }}>
                  {importError}
                </div>
              )}

              <div className="row" style={{ alignItems: 'flex-end', gap: 8, marginBottom: 8 }}>
                <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                  <label style={{ fontSize: 12 }}>Du</label>
                  <input
                    type="date"
                    value={importFrom}
                    onChange={(e) => setImportFrom(e.target.value)}
                  />
                </div>
                <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                  <label style={{ fontSize: 12 }}>Au</label>
                  <input
                    type="date"
                    value={importTo}
                    onChange={(e) => setImportTo(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="outline small"
                  onClick={handleImportPeriod}
                  disabled={importingPeriod || loadingManualRes}
                >
                  {importingPeriod ? 'Import…' : 'Importer la période'}
                </button>
                <button
                  type="button"
                  className="outline small"
                  onClick={handleLoadManualReservations}
                  disabled={loadingManualRes || importingPeriod}
                >
                  {loadingManualRes ? 'Chargement…' : 'Choisir des réservations'}
                </button>
              </div>

              {Array.isArray(manualReservations) && (
                <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                  {manualReservations.length === 0 ? (
                    <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                      Aucune réservation trouvée pour ce membre.
                    </p>
                  ) : (
                    <>
                      <div
                        style={{
                          maxHeight: 190,
                          overflowY: 'auto',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          marginBottom: 8,
                        }}
                      >
                        {manualReservations.map((r) => {
                          const { dateFormatee, heureDebut, heureFin } = fmtReservationParts(r);
                          const amountEur = fmtEur(((r.paid_cents ?? r.price_cents) || 0) / 100);
                          const checked = checkedResIds.includes(r.id);
                          return (
                            <label
                              key={r.id}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '6px 8px',
                                border: '1px solid var(--line)',
                                borderRadius: 8,
                                background: '#fff',
                                cursor: 'pointer',
                                fontSize: 13,
                                margin: 0,
                              }}
                            >
                              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleCheckedRes(r.id)}
                                  style={{ width: 'auto', margin: 0 }}
                                />
                                <span>
                                  <strong>{r.space_name}</strong> · {dateFormatee} ({heureDebut}–{heureFin})
                                  <span className="muted" style={{ marginLeft: 6 }}>
                                    Réf. {r.ref || `#${r.id}`}
                                  </span>
                                </span>
                              </span>
                              <strong style={{ whiteSpace: 'nowrap' }}>{amountEur}</strong>
                            </label>
                          );
                        })}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          type="button"
                          className="outline small"
                          onClick={() => {
                            setManualReservations(null);
                            setCheckedResIds([]);
                          }}
                        >
                          Fermer la liste
                        </button>
                        <button
                          type="button"
                          className="small"
                          onClick={handleAddCheckedReservations}
                          disabled={checkedResIds.length === 0}
                        >
                          Ajouter les réservations cochées ({checkedResIds.length})
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="row" style={{ marginBottom: 14 }}>
            <div className="field">
              <label>Date d&apos;émission</label>
              <input
                type="date"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>{isQuote ? 'Date de validité (échéance)' : 'Date d’échéance'}</label>
              <input
                type="date"
                value={dueOrExpiryDate}
                onChange={(e) => setDueOrExpiryDate(e.target.value)}
                required
              />
            </div>
          </div>

          <div style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <label style={{ margin: 0, fontWeight: 600 }}>Lignes de facturation</label>
              <button type="button" className="outline small" onClick={addLine}>
                <IconPlus size={14} /> Ajouter une ligne
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {items.map((item, idx) => (
                <div
                  key={idx}
                  style={{
                    border: '1px solid var(--line)',
                    borderRadius: 10,
                    padding: 10,
                    background: 'rgba(255,255,255,0.5)',
                  }}
                >
                  <div className="row" style={{ marginBottom: 8 }}>
                    <div className="field" style={{ flex: 2, marginBottom: 0 }}>
                      <label>Intitulé *</label>
                      <input
                        type="text"
                        value={item.title}
                        onChange={(e) => updateItem(idx, 'title', e.target.value)}
                        placeholder="Ex : Forfait Journée Open Space"
                        required
                      />
                    </div>
                    <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                      <label>Quantité</label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={item.quantity}
                        onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                        required
                      />
                    </div>
                    <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                      <label>Prix unitaire HT (€)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.unit_price}
                        onChange={(e) => updateItem(idx, 'unit_price', e.target.value)}
                        placeholder="0.00"
                        required
                      />
                    </div>
                  </div>
                  <div className="row" style={{ alignItems: 'flex-end' }}>
                    <div className="field" style={{ flex: 2, marginBottom: 0 }}>
                      <label>Description</label>
                      <input
                        type="text"
                        value={item.description}
                        onChange={(e) => updateItem(idx, 'description', e.target.value)}
                        placeholder="Détails complémentaires (optionnel)"
                      />
                    </div>
                    <div className="field" style={{ flex: 2, marginBottom: 0 }}>
                      <label>TVA</label>
                      <select
                        value={item.vat_rate}
                        onChange={(e) => updateItem(idx, 'vat_rate', e.target.value)}
                      >
                        {VAT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                    {items.length > 1 && (
                      <button
                        type="button"
                        className="danger small"
                        onClick={() => removeLine(idx)}
                        title="Supprimer cette ligne"
                      >
                        <IconTrash size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 18,
              padding: '10px 12px',
              background: 'rgba(64, 86, 106, 0.06)',
              borderRadius: 10,
              marginBottom: 14,
              fontSize: 14,
            }}
          >
            <span>Total HT : <strong>{fmtEur(totals.totalHt)}</strong></span>
            <span>TVA : <strong>{fmtEur(totals.totalVat)}</strong></span>
            <span>Total TTC : <strong>{fmtEur(totals.totalTtc)}</strong></span>
          </div>

          <div className="field">
            <label>Notes / Conditions</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ex : TVA non applicable, art. 293 B du CGI."
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 14 }}>
            <button type="button" className="outline" onClick={onClose} disabled={saving}>
              Annuler
            </button>
            <button type="submit" disabled={saving || !clientId}>
              {saving ? 'Création…' : isQuote ? 'Créer le devis' : 'Créer la facture'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ClientFormModal({ onClose, onCreated }) {
  const { toast } = useToast();

  const [sourceType, setSourceType] = useState('free'); // 'free' | 'member' | 'prospect'
  const [members, setMembers] = useState([]);
  const [prospects, setProspects] = useState([]);
  const [loadingSources, setLoadingSources] = useState(false);

  const [type, setType] = useState('company');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [vatNumber, setVatNumber] = useState('');
  const [address, setAddress] = useState('');
  const [zipCode, setZipCode] = useState('');
  const [city, setCity] = useState('');
  const [countryCode, setCountryCode] = useState('FR');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    setLoadingSources(true);
    Promise.allSettled([
      api.get('/admin/members'),
      api.get('/admin/prospects'),
    ]).then(([mRes, pRes]) => {
      if (mRes.status === 'fulfilled') setMembers(mRes.value?.members || []);
      if (pRes.status === 'fulfilled') setProspects(pRes.value?.prospects || []);
    }).finally(() => setLoadingSources(false));
  }, []);

  const applyMember = (memberId) => {
    const m = members.find((x) => String(x.id) === String(memberId));
    if (!m) return;
    setName(m.company || m.display_name || m.email || '');
    setEmail(m.email || '');
    setType(m.company ? 'company' : 'individual');
    if (m.address) setAddress(m.address);
    if (m.zip_code) setZipCode(m.zip_code);
    if (m.city) setCity(m.city);
  };

  const applyProspect = (prospectId) => {
    const p = prospects.find((x) => String(x.id) === String(prospectId));
    if (!p) return;
    const fullName = `${p.first_name || ''} ${p.last_name || ''}`.trim();
    setName(p.company || fullName || p.email || '');
    setEmail(p.email || '');
    setType(p.company ? 'company' : 'individual');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !email.trim()) {
      setError('Le nom et l’e-mail sont obligatoires.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.post('/admin/qonto/clients', {
        type,
        name: name.trim(),
        email: email.trim(),
        vat_number: vatNumber.trim() || undefined,
        address: address.trim() || undefined,
        zip_code: zipCode.trim() || undefined,
        city: city.trim() || undefined,
        country_code: countryCode.trim().toUpperCase() || 'FR',
        currency: 'EUR',
        locale: 'fr',
      });
      toast.ok('Client Qonto créé');
      await onCreated(res?.client || res);
    } catch (err) {
      setError(msg(err.code, err.serverMessage));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal"
        style={{ maxWidth: 560, width: '95vw', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <h2 style={{ margin: 0 }}>Nouveau client Qonto</h2>
          <button
            type="button"
            className="outline small"
            style={{ padding: '6px 8px' }}
            onClick={onClose}
            disabled={saving}
            aria-label="Fermer"
          >
            <IconX size={16} />
          </button>
        </div>

        {error && <div className="alert error" style={{ marginTop: 0 }}>{error}</div>}

        {/* Pré-remplissage depuis Cazalia */}
        <div style={{ marginBottom: 14 }}>
          <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600 }}>
            Pré-remplir depuis Cazalia (optionnel)
          </label>
          <div className="crm-pills" style={{ marginBottom: 8 }}>
            <button
              type="button"
              className={`crm-pill ${sourceType === 'free' ? 'active' : ''}`}
              onClick={() => setSourceType('free')}
            >
              Saisie libre
            </button>
            <button
              type="button"
              className={`crm-pill ${sourceType === 'member' ? 'active' : ''}`}
              onClick={() => setSourceType('member')}
            >
              Membre ({members.length})
            </button>
            <button
              type="button"
              className={`crm-pill ${sourceType === 'prospect' ? 'active' : ''}`}
              onClick={() => setSourceType('prospect')}
            >
              Prospect ({prospects.length})
            </button>
          </div>

          {sourceType === 'member' && (
            <select
              defaultValue=""
              onChange={(e) => applyMember(e.target.value)}
              disabled={loadingSources}
            >
              <option value="">— Choisir un membre Cazalia —</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.display_name || m.email} ({m.email})
                </option>
              ))}
            </select>
          )}

          {sourceType === 'prospect' && (
            <select
              defaultValue=""
              onChange={(e) => applyProspect(e.target.value)}
              disabled={loadingSources}
            >
              <option value="">— Choisir un prospect Cazalia —</option>
              {prospects.map((p) => (
                <option key={p.id} value={p.id}>
                  {`${p.first_name || ''} ${p.last_name || ''}`.trim() || p.email} ({p.email})
                </option>
              ))}
            </select>
          )}
        </div>

        <form onSubmit={handleSubmit}>
          <div className="row" style={{ marginBottom: 12 }}>
            <div className="field">
              <label>Type</label>
              <select value={type} onChange={(e) => setType(e.target.value)}>
                <option value="company">Société / Professionnel</option>
                <option value="individual">Particulier</option>
              </select>
            </div>
            <div className="field">
              <label>Nom / Raison sociale *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex : Studio Cazalia SAS"
                required
              />
            </div>
          </div>

          <div className="row" style={{ marginBottom: 12 }}>
            <div className="field">
              <label>E-mail *</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="facturation@exemple.fr"
                required
              />
            </div>
            <div className="field">
              <label>N° TVA intracommunautaire</label>
              <input
                type="text"
                value={vatNumber}
                onChange={(e) => setVatNumber(e.target.value)}
                placeholder="Optionnel"
              />
            </div>
          </div>

          <div className="field">
            <label>Adresse</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Rue, numéro (optionnel)"
            />
          </div>

          <div className="row" style={{ marginBottom: 14 }}>
            <div className="field">
              <label>Code postal</label>
              <input
                type="text"
                value={zipCode}
                onChange={(e) => setZipCode(e.target.value)}
                placeholder="34090"
              />
            </div>
            <div className="field">
              <label>Ville</label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Montpellier"
              />
            </div>
            <div className="field">
              <label>Pays</label>
              <input
                type="text"
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                maxLength={2}
                placeholder="FR"
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button type="button" className="outline" onClick={onClose} disabled={saving}>
              Annuler
            </button>
            <button type="submit" disabled={saving}>
              {saving ? 'Création…' : 'Créer le client'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
