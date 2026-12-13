import { useEffect, useState, useCallback, useMemo } from 'react';
import { api, msg } from '../api.js';
import ActionButton from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconCheckCircle,
  IconDownload,
  IconSearch,
  IconSparkles,
  IconTicket,
  IconTrash,
  IconUsers,
  IconX,
} from '../components/Icons.jsx';

const STATUSES = [
  ['nouveau', 'Nouveau'],
  ['contacte', 'Contacté'],
  ['journee_offerte', 'Journée offerte'],
  ['converti', 'Converti'],
  ['pas_interesse', 'Pas intéressé'],
];
const STATUS_LABEL = Object.fromEntries(STATUSES);
const STATUS_STYLE = {
  nouveau: { background: 'rgba(64,86,106,.12)', color: '#40566a' },
  contacte: { background: 'rgba(184,95,62,.16)', color: '#b85f3e' },
  journee_offerte: { background: 'rgba(142,167,155,.22)', color: '#4f6561' },
  converti: { background: '#648077', color: '#fff' },
  pas_interesse: { background: 'rgba(34,33,35,.10)', color: '#8092a0' },
};
const ACTIVITY_LABEL = {
  independant: 'Indépendant·e',
  salarie_teletravail: 'Télétravail',
  etudiant: 'Étudiant·e',
  entreprise: 'Entreprise',
  autre: 'Autre',
};

// Date ISO AAAA-MM-JJ -> JJ/MM/AAAA ; `DES_QUE_POSSIBLE` -> libellé.
const fmtStart = (v) => (v === 'DES_QUE_POSSIBLE' ? 'Dès que possible' : String(v).split('-').reverse().join('/'));

const norm = (s) => (s || '').toString().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const fmtDate = (iso) => {
  const d = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') ? '' : 'Z'));
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: '2-digit' });
};

function StatusBadge({ status }) {
  return (
    <span className="badge" style={{ ...STATUS_STYLE[status], fontWeight: 600 }}>
      {STATUS_LABEL[status] || status}
    </span>
  );
}

export default function AdminProspects() {
  const { toast } = useToast();
  const [prospects, setProspects] = useState([]);
  const [counts, setCounts] = useState({ total: 0 });
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [openId, setOpenId] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get('/admin/prospects');
      setProspects(r.prospects);
      setCounts(r.counts);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const q = norm(query.trim());
    return prospects.filter((p) => {
      if (statusFilter && p.status !== statusFilter) return false;
      if (!q) return true;
      return norm(`${p.first_name} ${p.last_name} ${p.email} ${p.phone}`).includes(q);
    });
  }, [prospects, query, statusFilter]);

  const open = prospects.find((p) => p.id === openId) || null;

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Prospects</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Les personnes qui se sont pré-inscrites via la page <code>/rejoindre</code>. Cliquez sur une ligne
            pour changer son statut, ajouter une note ou la supprimer.
          </p>
        </div>
        <div className="crm-header-actions">
          <a
            className="qa"
            href="/api/admin/prospects/export.csv"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <IconDownload size={15} /> Exporter en CSV
          </a>
        </div>
      </div>

      <div className="crm-kpi-grid">
        <button
          type="button"
          className={`crm-kpi-card ${statusFilter === '' ? 'active' : ''}`}
          onClick={() => setStatusFilter('')}
        >
          <div className="crm-kpi-label"><span>Contacts</span><IconUsers size={16} /></div>
          <div className="crm-kpi-val">{counts.total || 0}</div>
          <div className="crm-kpi-sub">Total pré-inscriptions</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${statusFilter === 'nouveau' ? 'active' : ''}`}
          onClick={() => setStatusFilter(statusFilter === 'nouveau' ? '' : 'nouveau')}
        >
          <div className="crm-kpi-label"><span>Nouveaux</span><IconSparkles size={16} /></div>
          <div className="crm-kpi-val" style={{ color: '#40566a' }}>{counts.nouveau || 0}</div>
          <div className="crm-kpi-sub">À recontacter</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${statusFilter === 'journee_offerte' ? 'active' : ''}`}
          onClick={() => setStatusFilter(statusFilter === 'journee_offerte' ? '' : 'journee_offerte')}
        >
          <div className="crm-kpi-label"><span>Journée offerte</span><IconTicket size={16} /></div>
          <div className="crm-kpi-val">{counts.journee_offerte || 0}</div>
          <div className="crm-kpi-sub">En essai découverte</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${statusFilter === 'converti' ? 'active' : ''}`}
          onClick={() => setStatusFilter(statusFilter === 'converti' ? '' : 'converti')}
        >
          <div className="crm-kpi-label"><span>Convertis</span><IconCheckCircle size={16} /></div>
          <div className="crm-kpi-val" style={{ color: '#648077' }}>{counts.converti || 0}</div>
          <div className="crm-kpi-sub">Devenus membres</div>
        </button>
      </div>

      <div className="card crm-toolbar">
        <div className="crm-toolbar-row">
          <div className="crm-search-box">
            <IconSearch size={16} className="crm-search-icon" />
            <input
              type="search"
              placeholder="Rechercher par nom, e-mail ou téléphone…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filtrer par statut">
            <option value="">Tous les statuts</option>
            {STATUSES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </div>

        <div className="crm-pills">
          <button
            type="button"
            className={`crm-pill ${statusFilter === '' ? 'active' : ''}`}
            onClick={() => setStatusFilter('')}
          >
            Tous
          </button>
          {STATUSES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={`crm-pill ${statusFilter === v ? 'active' : ''}`}
              onClick={() => setStatusFilter(statusFilter === v ? '' : v)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Contact</th><th>Téléphone</th><th>Sujet / origine</th><th>Activité</th><th>Statut</th>
                <th style={{ textAlign: 'right' }}>Reçu le</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => (
                <tr key={p.id} className="row-clickable" onClick={() => setOpenId(p.id)}>
                  <td>
                    <div className="crm-member-name">{p.first_name} {p.last_name}</div>
                    <div className="crm-member-sub">{p.email}</div>
                  </td>
                  <td className="muted">{p.phone}</td>
                  <td>
                    {p.subject ? <div style={{ fontSize: 13 }}>{p.subject}</div> : null}
                    <div className="muted" style={{ fontSize: 12 }}>{p.source || (p.subject ? '' : '-')}</div>
                  </td>
                  <td className="muted">{ACTIVITY_LABEL[p.activity] || '-'}</td>
                  <td><StatusBadge status={p.status} /></td>
                  <td className="muted" style={{ textAlign: 'right' }}>{fmtDate(p.created_at)}</td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr><td colSpan={6} className="muted">
                  {prospects.length === 0
                    ? 'Aucune pré-inscription pour l’instant. Partagez le lien /rejoindre pour commencer à collecter des contacts.'
                    : 'Aucun contact ne correspond à ce filtre.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {open && (
        <ProspectDetail
          prospect={open}
          onClose={() => setOpenId(null)}
          onChanged={load}
          onDeleted={() => { setOpenId(null); load(); }}
        />
      )}
    </div>
  );
}

function ProspectDetail({ prospect, onClose, onChanged, onDeleted }) {
  const { toast } = useToast();
  const [status, setStatus] = useState(prospect.status);
  const [note, setNote] = useState(prospect.note || '');
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);

  const changeStatus = async (next) => {
    setStatus(next);
    try {
      await api.patch(`/admin/prospects/${prospect.id}`, { status: next });
      toast.ok('Statut mis à jour', STATUS_LABEL[next] || next);
      onChanged();
    } catch (err) {
      toast.error('Mise à jour impossible', msg(err.code));
    }
  };

  const saveNote = async () => {
    setBusy(true);
    try {
      await api.patch(`/admin/prospects/${prospect.id}`, { note });
      toast.ok('Note enregistrée');
      onChanged();
    } catch (err) {
      toast.error('Enregistrement impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/admin/prospects/${prospect.id}`);
      toast.ok('Prospect supprimé');
      onDeleted();
    } catch (err) {
      toast.error('Suppression impossible', msg(err.code));
      setBusy(false);
      throw err;
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="flex-between" style={{ marginBottom: 4 }}>
          <h2 style={{ margin: 0 }}>{prospect.first_name} {prospect.last_name}</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="Fermer"><IconX size={16} /></button>
        </div>

        <table style={{ marginBottom: 14 }}>
          <tbody>
            <tr><td className="muted">E-mail</td><td style={{ textAlign: 'right' }}><a href={`mailto:${prospect.email}`}>{prospect.email}</a></td></tr>
            <tr><td className="muted">Téléphone</td><td style={{ textAlign: 'right' }}><a href={`tel:${prospect.phone}`}>{prospect.phone}</a></td></tr>
            <tr><td className="muted">Activité</td><td style={{ textAlign: 'right' }}>{ACTIVITY_LABEL[prospect.activity] || '-'}</td></tr>
            <tr><td className="muted">Reçu le</td><td style={{ textAlign: 'right' }}>{fmtDate(prospect.created_at)}</td></tr>
            {prospect.subject && <tr><td className="muted">Sujet</td><td style={{ textAlign: 'right' }}>{prospect.subject}</td></tr>}
            {prospect.office_seats != null && <tr><td className="muted">Nombre de postes</td><td style={{ textAlign: 'right' }}>{prospect.office_seats}</td></tr>}
            {prospect.office_duration && <tr><td className="muted">Durée envisagée</td><td style={{ textAlign: 'right' }}>{prospect.office_duration}</td></tr>}
            {prospect.office_start && <tr><td className="muted">Début souhaité</td><td style={{ textAlign: 'right' }}>{fmtStart(prospect.office_start)}</td></tr>}
            {prospect.source && <tr><td className="muted">Provenance</td><td style={{ textAlign: 'right' }}>{prospect.source}</td></tr>}
          </tbody>
        </table>

        <div className="field">
          <label>Statut du suivi</label>
          <select value={status} onChange={(e) => changeStatus(e.target.value)}>
            {STATUSES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </div>

        <div className="field">
          <label>Note interne</label>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex. : à rappeler après le 15, intéressé par une salle privative…" />
        </div>

        <div className="flex-between" style={{ marginTop: 6 }}>
          {confirmDel ? (
            <ActionButton className="danger small" disabled={busy} onClick={remove} loadingLabel="…" successLabel="Supprimé !">
              <IconTrash size={14} /> Confirmer la suppression
            </ActionButton>
          ) : (
            <button type="button" className="outline small" onClick={() => setConfirmDel(true)}>
              <IconTrash size={14} /> Supprimer
            </button>
          )}
          <ActionButton disabled={busy} onClick={saveNote} loadingLabel="…" successLabel="Note enregistrée !">
            <IconCheckCircle size={15} /> Enregistrer la note
          </ActionButton>
        </div>
      </div>
    </div>
  );
}
