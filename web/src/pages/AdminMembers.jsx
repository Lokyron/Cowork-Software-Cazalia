import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import CreateMemberModal from '../components/CreateMemberModal.jsx';
import AdminMemberBooking from '../components/AdminMemberBooking.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconAlertTriangle,
  IconCreditCard,
  IconDownload,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTicket,
  IconUserPlus,
  IconUsers,
} from '../components/Icons.jsx';

const norm = (s) =>
  (s || '').toString().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const TIER_LABELS = { ESSENTIEL: 'Essentiel', CONFORT: 'Confort', PREMIUM: 'Premium', NONE: 'Aucun' };
const ESSENTIEL_QUOTA_DAYS = 12;
const frShortDate = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: 'short', year: 'numeric' });
const fmtShortDate = (iso) => (iso ? frShortDate.format(new Date(iso)) : null);

const AVATAR_COLORS = ['#40566a', '#b85f3e', '#6E8A7B', '#2F4150', '#9C4E31', '#4d6b5c'];
const avatarColor = (id) => AVATAR_COLORS[Number(id || 0) % AVATAR_COLORS.length];
const getInitials = (m) => {
  const f = (m.first_name || m.display_name || '')[0] || '';
  const l = (m.last_name || '')[0] || '';
  return `${f}${l}`.toUpperCase() || 'M';
};

export default function AdminMembers() {
  const { toast } = useToast();
  const navigate = useNavigate();
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [quickFilter, setQuickFilter] = useState('all'); // KPI + pills
  const [tierFilter, setTierFilter] = useState('all');
  const [sortBy, setSortBy] = useState('name');
  const [creating, setCreating] = useState(false);
  const [booking, setBooking] = useState(null);
  const [syncingBrevo, setSyncingBrevo] = useState(false);
  const [params, setParams] = useSearchParams();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/admin/members');
      setMembers(r.members || []);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    } finally {
      setLoading(false);
    }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  // Passerelles depuis le tableau de bord : ?open=<id> (fiche) ou ?new=1 (création).
  useEffect(() => {
    if (params.get('new') === '1') setCreating(true);
    const open = params.get('open');
    if (open) navigate(`/admin/membres/${open}`, { replace: true });
    if (params.get('new')) setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stats = useMemo(() => {
    const total = members.length;
    const admins = members.filter((m) => m.role === 'admin').length;
    const subscribed = members.filter((m) => m.subscription_status === 'active' || m.subscription_status === 'past_due');
    const stripeCount = subscribed.filter((m) => m.subscription_source === 'stripe').length;
    const adminSubCount = subscribed.filter((m) => m.subscription_source === 'admin').length;
    const unverifiedCount = members.filter((m) => m.role !== 'admin' && !m.email_verified).length;
    const pastDueCount = members.filter((m) => m.subscription_status === 'past_due').length;
    const attentionCount = members.filter((m) => (m.role !== 'admin' && !m.email_verified) || m.subscription_status === 'past_due').length;
    const freeCount = members.filter((m) => m.role !== 'admin' && m.subscription_status !== 'active' && m.subscription_status !== 'past_due').length;
    return { total, admins, subscribedCount: subscribed.length, stripeCount, adminSubCount, unverifiedCount, pastDueCount, attentionCount, freeCount };
  }, [members]);

  const filtered = useMemo(() => {
    const q = norm(query.trim());
    const list = members.filter((m) => {
      if (q) {
        const hay = norm(`${m.first_name || ''} ${m.last_name || ''} ${m.display_name} ${m.email} ${m.phone || ''} ${m.subscription_admin_note || ''}`);
        if (!hay.includes(q)) return false;
      }
      if (tierFilter !== 'all') {
        const activeTier = (m.subscription_status === 'active' || m.subscription_status === 'past_due') ? m.subscription_tier : 'NONE';
        if (activeTier !== tierFilter) return false;
      }
      const isSub = m.subscription_status === 'active' || m.subscription_status === 'past_due';
      if (quickFilter === 'subscribed' && !isSub) return false;
      if (quickFilter === 'stripe' && !(isSub && m.subscription_source === 'stripe')) return false;
      if (quickFilter === 'admin_sub' && !(isSub && m.subscription_source === 'admin')) return false;
      if (quickFilter === 'free' && (isSub || m.role === 'admin')) return false;
      if (quickFilter === 'attention' && !((m.role !== 'admin' && !m.email_verified) || m.subscription_status === 'past_due')) return false;
      if (quickFilter === 'admin' && m.role !== 'admin') return false;
      return true;
    });

    const sorted = [...list];
    if (sortBy === 'name') sorted.sort((a, b) => (a.display_name || '').localeCompare(b.display_name || '', 'fr'));
    if (sortBy === 'recent') sorted.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    if (sortBy === 'bookings') sorted.sort((a, b) => (b.reservation_count || 0) - (a.reservation_count || 0));
    return sorted;
  }, [members, query, tierFilter, quickFilter, sortBy]);

  const exportCsv = () => {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['ID', 'Nom', 'Email', 'Téléphone', 'Rôle', 'Email vérifié', '2FA', 'Newsletter', 'Abonnement', 'Source', 'Réservations', 'Inscription'];
    const rows = filtered.map((m) => [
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
    toast.ok('Export CSV téléchargé', `${filtered.length} membre(s) exporté(s).`);
  };

  const syncBrevo = async () => {
    setSyncingBrevo(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés (Brevo)',
        `${r.synced}/${r.total} membres traités (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} en échec` : ''}.`,
      );
    } catch (err) {
      toast.error('Synchronisation Brevo impossible', msg(err.code));
    } finally {
      setSyncingBrevo(false);
    }
  };

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Membres &amp; Clients</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Annuaire complet, suivi des abonnements, quotas Open Space et accès rapides aux fiches clients.
          </p>
        </div>
        <div className="crm-header-actions">
          <button type="button" className="outline" onClick={syncBrevo} disabled={syncingBrevo}>
            <IconRefresh size={15} /> {syncingBrevo ? 'Synchro Brevo…' : 'Synchroniser Brevo'}
          </button>
          <button type="button" className="outline" onClick={exportCsv} disabled={filtered.length === 0}>
            <IconDownload size={15} /> Exporter CSV
          </button>
          <button type="button" onClick={() => setCreating(true)}>
            <IconUserPlus size={15} /> Nouveau membre
          </button>
        </div>
      </div>

      {/* KPIs cliquables */}
      <div className="crm-kpi-grid">
        <button
          type="button"
          className={`crm-kpi-card ${quickFilter === 'all' ? 'active' : ''}`}
          onClick={() => { setQuickFilter('all'); setTierFilter('all'); }}
        >
          <div className="crm-kpi-label"><span>Total comptes</span><IconUsers size={16} /></div>
          <div className="crm-kpi-val">{stats.total}</div>
          <div className="crm-kpi-sub">{stats.total - stats.admins} membres · {stats.admins} admin</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${quickFilter === 'subscribed' ? 'active' : ''}`}
          onClick={() => { setQuickFilter('subscribed'); setTierFilter('all'); }}
        >
          <div className="crm-kpi-label"><span>Abonnements actifs</span><IconCreditCard size={16} /></div>
          <div className="crm-kpi-val">{stats.subscribedCount}</div>
          <div className="crm-kpi-sub">{stats.stripeCount} Stripe · {stats.adminSubCount} Offert</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${quickFilter === 'attention' ? 'active' : ''}`}
          onClick={() => { setQuickFilter('attention'); setTierFilter('all'); }}
        >
          <div className="crm-kpi-label"><span>Points de vigilance</span><IconAlertTriangle size={16} /></div>
          <div className="crm-kpi-val">{stats.attentionCount}</div>
          <div className="crm-kpi-sub">{stats.unverifiedCount} e-mail · {stats.pastDueCount} impayé</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${quickFilter === 'free' ? 'active' : ''}`}
          onClick={() => { setQuickFilter('free'); setTierFilter('NONE'); }}
        >
          <div className="crm-kpi-label"><span>Membres à la carte</span><IconTicket size={16} /></div>
          <div className="crm-kpi-val">{stats.freeCount}</div>
          <div className="crm-kpi-sub">Sans abonnement récurrent</div>
        </button>
      </div>

      {/* Recherche & Filtres */}
      <div className="card crm-toolbar">
        <div className="crm-toolbar-row">
          <div className="crm-search-box">
            <IconSearch size={16} className="crm-search-icon" />
            <input
              type="search"
              placeholder="Rechercher par prénom, nom, téléphone, e-mail ou note interne…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select value={tierFilter} onChange={(e) => setTierFilter(e.target.value)} aria-label="Filtrer par formule">
            <option value="all">Toutes les formules</option>
            <option value="ESSENTIEL">Essentiel</option>
            <option value="CONFORT">Confort</option>
            <option value="PREMIUM">Premium</option>
            <option value="NONE">Aucun abonnement</option>
          </select>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="Trier les membres">
            <option value="name">Tri : Nom A → Z</option>
            <option value="recent">Tri : Inscription récente</option>
            <option value="bookings">Tri : Plus actifs</option>
          </select>
        </div>

        <div className="crm-pills">
          {[
            { id: 'all', label: 'Tous' },
            { id: 'stripe', label: 'Abonnés Stripe' },
            { id: 'admin_sub', label: 'Abonnements offerts' },
            { id: 'attention', label: 'À vérifier / Incident' },
            { id: 'admin', label: 'Administrateurs' },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              className={`crm-pill ${quickFilter === p.id ? 'active' : ''}`}
              onClick={() => setQuickFilter(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tableau annuaire */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Membre</th>
                <th>Contact</th>
                <th>Abonnement &amp; Quota</th>
                <th>Activité</th>
                <th>Statut compte</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 28 }}>Chargement des membres…</td></tr>
              )}
              {!loading && filtered.map((m) => {
                const subActive = m.subscription_status === 'active' || m.subscription_status === 'past_due';
                const tierLabel = TIER_LABELS[m.subscription_tier];
                const isEssentiel = subActive && m.subscription_tier === 'ESSENTIEL';
                const quotaUsed = Number(m.open_space_quota_used || 0);
                const quotaPct = Math.min(100, (quotaUsed / ESSENTIEL_QUOTA_DAYS) * 100);

                return (
                  <tr key={m.id} className="row-clickable" onClick={() => navigate(`/admin/membres/${m.id}`)}>
                    <td>
                      <div className="crm-member-cell">
                        <div className="crm-avatar" style={{ background: avatarColor(m.id) }}>{getInitials(m)}</div>
                        <div>
                          <div className="crm-member-name">{m.display_name}</div>
                          <div className="crm-member-sub">Inscrit le {fmtShortDate(m.created_at) || '-'}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div>{m.email}</div>
                      <div className="crm-member-sub">{m.phone || '-'}</div>
                    </td>
                    <td>
                      {subActive && tierLabel ? (
                        <div>
                          <span className={`badge ${m.subscription_status === 'past_due' ? 'red' : (m.subscription_source === 'admin' ? 'green' : 'grey')}`}>
                            {tierLabel} · {m.subscription_status === 'past_due' ? 'Impayé' : (m.subscription_source === 'admin' ? 'Offert' : 'Stripe')}
                          </span>
                          {isEssentiel && (
                            <div className="crm-quota-mini">
                              <div className="crm-quota-bar">
                                <div className={`crm-quota-fill ${quotaPct > 75 ? 'warn' : ''}`} style={{ width: `${quotaPct}%` }} />
                              </div>
                              <div className="crm-quota-text">{quotaUsed} / {ESSENTIEL_QUOTA_DAYS} j</div>
                            </div>
                          )}
                          {!isEssentiel && m.current_period_end && (
                            <div className="crm-member-sub" style={{ marginTop: 3 }}>Échéance : {fmtShortDate(m.current_period_end)}</div>
                          )}
                        </div>
                      ) : (
                        <span className="badge grey">À la carte</span>
                      )}
                    </td>
                    <td>
                      <div style={{ fontWeight: 500 }}>{m.reservation_count || 0} résa(s)</div>
                      <div className="crm-member-sub">
                        {m.last_visit_at ? `Dernière : ${fmtShortDate(m.last_visit_at)}` : 'Aucune visite'}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {m.role === 'admin' ? (
                          <span className="badge grey">Administrateur</span>
                        ) : !m.email_verified ? (
                          <span className="badge red">E-mail à vérifier</span>
                        ) : m.totp_enabled ? (
                          <span className="badge green">Vérifié · 2FA</span>
                        ) : (
                          <span className="badge green">Vérifié</span>
                        )}
                        <span className={`badge ${m.notify_marketing ? 'green' : 'grey'}`}>
                          {m.notify_marketing ? 'Newsletter : Oui' : 'Newsletter : Non'}
                        </span>
                      </div>
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="outline small" onClick={() => navigate(`/admin/membres/${m.id}`)}>
                        Fiche
                      </button>
                      <button
                        type="button"
                        className="outline small"
                        style={{ marginLeft: 6 }}
                        onClick={() => setBooking(m)}
                      >
                        <IconPlus size={13} /> Réserver
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!loading && filtered.length === 0 && (
                <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 28 }}>Aucun membre ne correspond aux critères actuels.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {booking && (
        <AdminMemberBooking
          member={booking}
          onClose={() => setBooking(null)}
          onDone={(text) => { setBooking(null); toast.ok('Réservation créée', text); load(); }}
        />
      )}

      {creating && (
        <CreateMemberModal
          onClose={() => setCreating(false)}
          onCreated={load}
        />
      )}
    </div>
  );
}
