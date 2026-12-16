import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import CreateMemberModal from '../components/CreateMemberModal.jsx';
import ActionButton from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconCheckCircle,
  IconDownload,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconUserPlus,
  IconX,
} from '../components/Icons.jsx';
import './mobile-admin.css';

const norm = (s) =>
  (s || '').toString().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const TIER_LABELS = { ESSENTIEL: 'Essentiel', CONFORT: 'Confort', PREMIUM: 'Premium', NONE: 'Aucun' };
const frShortDate = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: 'short', year: 'numeric' });
const fmtShortDate = (iso) => (iso ? frShortDate.format(new Date(iso)) : null);

const AVATAR_COLORS = ['#40566a', '#b85f3e', '#6E8A7B', '#2F4150', '#9C4E31', '#4d6b5c'];
const avatarColor = (id) => AVATAR_COLORS[Number(id || 0) % AVATAR_COLORS.length];
const getInitials = (m) => {
  const f = (m.first_name || m.display_name || '')[0] || '';
  const l = (m.last_name || '')[0] || '';
  return `${f}${l}`.toUpperCase() || 'M';
};

const PROSPECT_STATUSES = [
  ['nouveau', 'Nouveau', 'navy'],
  ['contacte', 'Contacté', 'accent'],
  ['journee_offerte', 'Journée offerte', 'olive'],
  ['converti', 'Converti', 'green'],
  ['pas_interesse', 'Pas intéressé', 'grey'],
];
const PROSPECT_STATUS_MAP = Object.fromEntries(PROSPECT_STATUSES.map(([v, label, cls]) => [v, { label, cls }]));

const ACTIVITY_LABEL = {
  independant: 'Indépendant·e',
  salarie_teletravail: 'Télétravail',
  etudiant: 'Étudiant·e',
  entreprise: 'Entreprise',
  autre: 'Autre',
};

const fmtStart = (v) => (v === 'DES_QUE_POSSIBLE' ? 'Dès que possible' : String(v).split('-').reverse().join('/'));
const fmtProspectDate = (iso) => {
  const d = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') ? '' : 'Z'));
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: '2-digit' });
};

function ChevronRight() {
  const syncBrevo = async () => {
    setSyncingBrevo(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés (Brevo)',
        `${r.synced}/${r.total} membres (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} échec(s)` : ''}.`,
      );
    } catch (err) {
      toast.error('Synchronisation Brevo impossible', msg(err.code));
    } finally {
      setSyncingBrevo(false);
    }
  };

  return (
    <svg className="ma-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

export default function MobileClients({ initialSegment = 'members' }) {
  const { toast } = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const [segment, setSegment] = useState(initialSegment);
  useEffect(() => {
    setSegment(initialSegment);
  }, [initialSegment]);

  // ── Members state ──
  const [members, setMembers] = useState([]);
  const [membersLoading, setMembersLoading] = useState(true);
  const [memberQuery, setMemberQuery] = useState('');
  const [memberFilter, setMemberFilter] = useState('all'); // 'all' | 'sub' | 'active30' | 'unverified'
  const [creating, setCreating] = useState(false);
  const [syncingBrevo, setSyncingBrevo] = useState(false);

  // ── Prospects state ──
  const [prospects, setProspects] = useState([]);
  const [prospectsLoading, setProspectsLoading] = useState(true);
  const [prospectQuery, setProspectQuery] = useState('');
  const [prospectFilter, setProspectFilter] = useState('');
  const [openProspectId, setOpenProspectId] = useState(null);

  const loadMembers = useCallback(async () => {
    setMembersLoading(true);
    try {
      const r = await api.get('/admin/members');
      setMembers(r.members || []);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    } finally {
      setMembersLoading(false);
    }
  }, [toast]);

  const loadProspects = useCallback(async () => {
    setProspectsLoading(true);
    try {
      const r = await api.get('/admin/prospects');
      setProspects(r.prospects || []);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    } finally {
      setProspectsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadMembers();
    loadProspects();
  }, [loadMembers, loadProspects]);

  // Passerelles depuis le tableau de bord : ?open=<id> ou ?new=1
  useEffect(() => {
    if (params.get('new') === '1') setCreating(true);
    const open = params.get('open');
    if (open) navigate(`/admin/membres/${open}`, { replace: true });
    if (params.get('new')) setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchSegment = (next) => {
    setSegment(next);
    navigate(next === 'members' ? '/admin/membres' : '/admin/prospects');
  };

  const filteredMembers = useMemo(() => {
    const q = norm(memberQuery.trim());
    const cutoff30 = Date.now() - 30 * 86400 * 1000;
    return members
      .filter((m) => {
        if (q) {
          const hay = norm(`${m.first_name || ''} ${m.last_name || ''} ${m.display_name} ${m.email} ${m.phone || ''} ${m.subscription_admin_note || ''}`);
          if (!hay.includes(q)) return false;
        }
        const isSub = m.subscription_status === 'active' || m.subscription_status === 'past_due';
        if (memberFilter === 'sub' && !isSub) return false;
        if (memberFilter === 'active30') {
          if (!m.last_visit_at || new Date(m.last_visit_at).getTime() < cutoff30) return false;
        }
        if (memberFilter === 'unverified') {
          const needsAttention = (m.role !== 'admin' && !m.email_verified) || m.subscription_status === 'past_due';
          if (!needsAttention) return false;
        }
        return true;
      })
      .sort((a, b) => (a.display_name || '').localeCompare(b.display_name || '', 'fr'));
  }, [members, memberQuery, memberFilter]);

  const exportMembersCsv = () => {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['ID', 'Nom', 'Email', 'Téléphone', 'Rôle', 'Email vérifié', '2FA', 'Newsletter', 'Abonnement', 'Source', 'Réservations', 'Inscription'];
    const rows = filteredMembers.map((m) => [
      m.id,
      m.display_name,
      m.email,
      m.phone || '',
      m.role,
      m.email_verified ? 'Oui' : 'Non',
      m.totp_enabled ? 'Oui' : 'Non',
      m.notify_marketing ? 'Oui' : 'Non',
      TIER_LABELS[m.subscription_tier] || 'Aucun',
      m.subscription_source || 'none',
      m.reservation_count || 0,
      fmtShortDate(m.created_at) || '',
    ].map(esc).join(';'));
    const csv = `\uFEFF${headers.map(esc).join(';')}\n${rows.join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cazalia-membres-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.ok('Export CSV téléchargé', `${filteredMembers.length} membre(s) exporté(s).`);
  };

  const filteredProspects = useMemo(() => {
    const q = norm(prospectQuery.trim());
    return prospects.filter((p) => {
      if (prospectFilter && p.status !== prospectFilter) return false;
      if (!q) return true;
      return norm(`${p.first_name} ${p.last_name} ${p.email} ${p.phone}`).includes(q);
    });
  }, [prospects, prospectQuery, prospectFilter]);

  const openProspect = prospects.find((p) => p.id === openProspectId) || null;

  const syncBrevo = async () => {
    setSyncingBrevo(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés (Brevo)',
        `${r.synced}/${r.total} membres (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} échec(s)` : ''}.`,
      );
    } catch (err) {
      toast.error('Synchronisation Brevo impossible', msg(err.code));
    } finally {
      setSyncingBrevo(false);
    }
  };

  return (
    <div className="ma-root">
      <div className="ma-header">
        <div className="ma-header-left">
          <div className="ma-header-title-wrap">
            <div className="ma-kicker">Clientèle</div>
            <h1 className="ma-title">{segment === 'members' ? 'Membres' : 'Prospects'}</h1>
          </div>
        </div>
        <div className="ma-header-actions">
          {segment === 'members' ? (
            <button type="button" className="ma-btn accent sm" onClick={() => setCreating(true)}>
              <IconUserPlus size={14} /> Nouveau
            </button>
          ) : (
            <a className="ma-btn outline sm" href="/api/admin/prospects/export.csv" style={{ textDecoration: 'none' }}>
              <IconDownload size={14} /> CSV
            </a>
          )}
        </div>
      </div>

      <div className="ma-segmented" role="tablist">
        <span className={`ma-seg-thumb ${segment === 'prospects' ? 'right' : ''}`} aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={segment === 'members'}
          className={`ma-seg-btn ${segment === 'members' ? 'active' : ''}`}
          onClick={() => switchSegment('members')}
        >
          Membres ({members.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={segment === 'prospects'}
          className={`ma-seg-btn ${segment === 'prospects' ? 'active' : ''}`}
          onClick={() => switchSegment('prospects')}
        >
          Prospects ({prospects.length})
        </button>
      </div>

      {segment === 'members' ? (
        <>
          <div className="ma-search-box">
            <IconSearch size={16} className="ma-search-icon" />
            <input
              type="search"
              placeholder="Nom, e-mail, téléphone ou note…"
              value={memberQuery}
              onChange={(e) => setMemberQuery(e.target.value)}
            />
          </div>

          <div className="ma-chips-scroll">
            {[
              { id: 'all', label: 'Tous' },
              { id: 'sub', label: 'Abonnés' },
              { id: 'active30', label: 'Actifs 30j' },
              { id: 'unverified', label: 'À vérifier' },
            ].map((c) => (
              <button
                key={c.id}
                type="button"
                className={`ma-chip ${memberFilter === c.id ? 'active' : ''}`}
                onClick={() => setMemberFilter(c.id)}
              >
                {c.label}
              </button>
            ))}
            <button
              type="button"
              className="ma-chip"
              onClick={exportMembersCsv}
              disabled={filteredMembers.length === 0}
            >
              <IconDownload size={13} /> CSV
            </button>
            <button
              type="button"
              className="ma-chip"
              onClick={syncBrevo}
              disabled={syncingBrevo}
            >
              <IconRefresh size={13} /> {syncingBrevo ? 'Brevo…' : 'Synchro Brevo'}
            </button>
          </div>

          {membersLoading ? (
            <div className="ma-card ma-empty">Chargement des membres…</div>
          ) : filteredMembers.length === 0 ? (
            <div className="ma-card ma-empty">Aucun membre ne correspond aux critères.</div>
          ) : (
            <div>
              {filteredMembers.map((m) => {
                const subActive = m.subscription_status === 'active' || m.subscription_status === 'past_due';
                const tierLabel = TIER_LABELS[m.subscription_tier];
                const unverified = m.role !== 'admin' && !m.email_verified;

                const syncBrevo = async () => {
    setSyncingBrevo(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés (Brevo)',
        `${r.synced}/${r.total} membres (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} échec(s)` : ''}.`,
      );
    } catch (err) {
      toast.error('Synchronisation Brevo impossible', msg(err.code));
    } finally {
      setSyncingBrevo(false);
    }
  };

  return (
                  <button
                    key={m.id}
                    type="button"
                    className="ma-list-card"
                    onClick={() => navigate(`/admin/membres/${m.id}`)}
                  >
                    <div className="ma-avatar" style={{ background: avatarColor(m.id) }}>
                      {getInitials(m)}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <strong style={{ fontSize: 13.5, color: 'var(--ma-navy)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {m.display_name}
                        </strong>
                        {subActive && tierLabel ? (
                          <span className={`ma-badge ${m.subscription_status === 'past_due' ? 'red' : 'olive'}`}>
                            {tierLabel}
                          </span>
                        ) : (
                          <span className="ma-badge grey">À la carte</span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ma-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {m.email}
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, color: 'var(--ma-navy-mid)', fontWeight: 600 }}>
                          {m.reservation_count || 0} résa(s)
                        </span>
                        {unverified && <span className="ma-badge amber">À vérifier</span>}
                        {m.subscription_status === 'past_due' && <span className="ma-badge red">Impayé</span>}
                        {m.role === 'admin' && <span className="ma-badge navy">Admin</span>}
                      </div>
                    </div>
                    <ChevronRight />
                  </button>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="ma-search-box">
            <IconSearch size={16} className="ma-search-icon" />
            <input
              type="search"
              placeholder="Nom, e-mail ou téléphone…"
              value={prospectQuery}
              onChange={(e) => setProspectQuery(e.target.value)}
            />
          </div>

          <div className="ma-chips-scroll">
            <button
              type="button"
              className={`ma-chip ${prospectFilter === '' ? 'active' : ''}`}
              onClick={() => setProspectFilter('')}
            >
              Tous
            </button>
            {PROSPECT_STATUSES.map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`ma-chip ${prospectFilter === val ? 'active' : ''}`}
                onClick={() => setProspectFilter(prospectFilter === val ? '' : val)}
              >
                {label}
              </button>
            ))}
          </div>

          {prospectsLoading ? (
            <div className="ma-card ma-empty">Chargement des prospects…</div>
          ) : filteredProspects.length === 0 ? (
            <div className="ma-card ma-empty">
              {prospects.length === 0
                ? 'Aucune pré-inscription pour l’instant.'
                : 'Aucun prospect ne correspond à ce filtre.'}
            </div>
          ) : (
            <div>
              {filteredProspects.map((p) => {
                const st = PROSPECT_STATUS_MAP[p.status] || { label: p.status, cls: 'grey' };
                const initials = `${(p.first_name || '')[0] || ''}${(p.last_name || '')[0] || ''}`.toUpperCase() || 'P';
                const syncBrevo = async () => {
    setSyncingBrevo(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés (Brevo)',
        `${r.synced}/${r.total} membres (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} échec(s)` : ''}.`,
      );
    } catch (err) {
      toast.error('Synchronisation Brevo impossible', msg(err.code));
    } finally {
      setSyncingBrevo(false);
    }
  };

  return (
                  <button
                    key={p.id}
                    type="button"
                    className="ma-list-card"
                    onClick={() => setOpenProspectId(p.id)}
                  >
                    <div className="ma-avatar sand">{initials}</div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <strong style={{ fontSize: 13.5, color: 'var(--ma-navy)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {p.first_name} {p.last_name}
                        </strong>
                        <span className={`ma-badge ${st.cls}`}>{st.label}</span>
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--ma-ink)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {p.subject || p.email}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ma-muted)' }}>
                        {fmtProspectDate(p.created_at)}{p.phone ? ` · ${p.phone}` : ''}
                      </div>
                    </div>
                    <ChevronRight />
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {creating && (
        <CreateMemberModal
          onClose={() => setCreating(false)}
          onCreated={loadMembers}
        />
      )}

      {openProspect && (
        <ProspectBottomSheet
          prospect={openProspect}
          onClose={() => setOpenProspectId(null)}
          onChanged={loadProspects}
          onDeleted={() => { setOpenProspectId(null); loadProspects(); }}
        />
      )}
    </div>
  );
}

function ProspectBottomSheet({ prospect, onClose, onChanged, onDeleted }) {
  const { toast } = useToast();
  const [status, setStatus] = useState(prospect.status);
  const [note, setNote] = useState(prospect.note || '');
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);

  const changeStatus = async (next) => {
    setStatus(next);
    try {
      await api.patch(`/admin/prospects/${prospect.id}`, { status: next });
      toast.ok('Statut mis à jour', PROSPECT_STATUS_MAP[next]?.label || next);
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

  const syncBrevo = async () => {
    setSyncingBrevo(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés (Brevo)',
        `${r.synced}/${r.total} membres (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} échec(s)` : ''}.`,
      );
    } catch (err) {
      toast.error('Synchronisation Brevo impossible', msg(err.code));
    } finally {
      setSyncingBrevo(false);
    }
  };

  return (
    <div className="ma-sheet-backdrop" onClick={onClose}>
      <div className="ma-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="ma-sheet-handle" />
        <div className="ma-sheet-header">
          <h2>{prospect.first_name} {prospect.last_name}</h2>
          <button type="button" className="ma-icon-btn" onClick={onClose} aria-label="Fermer">
            <IconX size={16} />
          </button>
        </div>
        <div className="ma-sheet-body">
          <div className="ma-card" style={{ marginBottom: 12 }}>
            <div className="ma-kv">
              <span className="ma-kv-label">E-mail</span>
              <span className="ma-kv-val"><a href={`mailto:${prospect.email}`}>{prospect.email}</a></span>
            </div>
            <div className="ma-kv">
              <span className="ma-kv-label">Téléphone</span>
              <span className="ma-kv-val"><a href={`tel:${prospect.phone}`}>{prospect.phone}</a></span>
            </div>
            <div className="ma-kv">
              <span className="ma-kv-label">Activité</span>
              <span className="ma-kv-val">{ACTIVITY_LABEL[prospect.activity] || '-'}</span>
            </div>
            <div className="ma-kv">
              <span className="ma-kv-label">Reçu le</span>
              <span className="ma-kv-val">{fmtProspectDate(prospect.created_at)}</span>
            </div>
            {prospect.subject && (
              <div className="ma-kv">
                <span className="ma-kv-label">Sujet</span>
                <span className="ma-kv-val">{prospect.subject}</span>
              </div>
            )}
            {prospect.office_seats != null && (
              <div className="ma-kv">
                <span className="ma-kv-label">Postes</span>
                <span className="ma-kv-val">{prospect.office_seats}</span>
              </div>
            )}
            {prospect.office_duration && (
              <div className="ma-kv">
                <span className="ma-kv-label">Durée</span>
                <span className="ma-kv-val">{prospect.office_duration}</span>
              </div>
            )}
            {prospect.office_start && (
              <div className="ma-kv">
                <span className="ma-kv-label">Début</span>
                <span className="ma-kv-val">{fmtStart(prospect.office_start)}</span>
              </div>
            )}
            {prospect.source && (
              <div className="ma-kv">
                <span className="ma-kv-label">Provenance</span>
                <span className="ma-kv-val">{prospect.source}</span>
              </div>
            )}
          </div>

          <div className="ma-field">
            <label>Statut du suivi</label>
            <select value={status} onChange={(e) => changeStatus(e.target.value)}>
              {PROSPECT_STATUSES.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </div>

          <div className="ma-field">
            <label>Note interne</label>
            <textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ex. : à rappeler après le 15, intéressé par une salle privative…"
            />
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            {confirmDel ? (
              <ActionButton className="ma-btn danger sm" disabled={busy} onClick={remove} loadingLabel="…" successLabel="Supprimé !">
                <IconTrash size={14} /> Confirmer
              </ActionButton>
            ) : (
              <button type="button" className="ma-btn danger sm" onClick={() => setConfirmDel(true)}>
                <IconTrash size={14} /> Supprimer
              </button>
            )}
            <ActionButton className="ma-btn sm" style={{ flex: 1 }} disabled={busy} onClick={saveNote} loadingLabel="…" successLabel="Enregistrée !">
              <IconCheckCircle size={14} /> Enregistrer la note
            </ActionButton>
          </div>
        </div>
      </div>
    </div>
  );
}
