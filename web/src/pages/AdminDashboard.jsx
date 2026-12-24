import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { api, msg } from '../api.js';
import { addDaysStr, fmtDateTime, fmtTime, parisDateKey, parisLocalToUtcIso, toDate, todayStr } from '../time.js';
import { useToast } from '../components/Toast.jsx';
import ReservationDetail from '../components/ReservationDetail.jsx';
import {
  getAdminPushStatus,
  isPushSupported,
  subscribeAdminPush,
  testAdminPush,
  unsubscribeAdminPush,
} from '../lib/pushClient.js';
import {
  IconAlertTriangle,
  IconBarChart,
  IconBuilding,
  IconCalendar,
  IconCheckCircle,
  IconClock,
  IconCreditCard,
  IconUserPlus,
  IconUsers,
} from '../components/Icons.jsx';

const eur = (n) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const daysAgo = (created) => {
  const n = Math.floor((Date.now() - toDate(created).getTime()) / 86_400_000);
  return n <= 0 ? "aujourd'hui" : n === 1 ? 'hier' : `il y a ${n} j`;
};

function Delta({ value, unit = '', invert = false }) {
  if (!value) return <span className="kpi-d mut">= stable</span>;
  const up = invert ? value < 0 : value > 0;
  return (
    <span className={`kpi-d ${up ? 'up' : 'down'}`}>
      {value > 0 ? '+' : ''}{value}{unit}
    </span>
  );
}

export default function AdminDashboard() {
  const { toast } = useToast();
  const [d, setD] = useState(null);
  // Commandes restées en attente : le webhook Stripe n'a jamais abouti, ou le
  // paiement n'a pas été mené à son terme. Elles sont annoncées au membre comme
  // « paiement en cours de traitement », d'où la nécessité de pouvoir trancher.
  const [pending, setPending] = useState([]);
  const [tasks, setTasks] = useState({ cancelled_refunds: [], unqualified_refunds: [], missing_codes: [], open_claims: [], upcoming_closures: [], deletion_requests: [] });
  const [upcomingRes, setUpcomingRes] = useState([]);
  const [selectedTaskRes, setSelectedTaskRes] = useState(null);
  const [busyClaim, setBusyClaim] = useState(null);
  const [busyOrder, setBusyOrder] = useState(null);
  const [busyRefund, setBusyRefund] = useState(null);
  const [busyDeletion, setBusyDeletion] = useState(null);
  const [orderFeedback, setOrderFeedback] = useState(null);
  const [pushState, setPushState] = useState({ loading: true, subscribed: false, count: 0, busy: false, msg: null });

  const load = useCallback(
    () => api.get('/admin/dashboard').then(setD).catch(() => {}),
    [],
  );
  const loadPending = useCallback(
    () => api.get('/admin/orders/pending').then((r) => setPending(r.orders || [])).catch(() => {}),
    [],
  );
  const loadTasks = useCallback(
    () => api.get('/admin/tasks').then((r) => setTasks({
      cancelled_refunds: r.cancelled_refunds || [],
      unqualified_refunds: r.unqualified_refunds || [],
      missing_codes: r.missing_codes || [],
      open_claims: r.open_claims || [],
      upcoming_closures: r.upcoming_closures || [],
      deletion_requests: r.deletion_requests || [],
    })).catch(() => {}),
    [],
  );
  const loadUpcomingReservations = useCallback(() => {
    const today = todayStr();
    const from = parisLocalToUtcIso(today, '00:00');
    const to = parisLocalToUtcIso(addDaysStr(today, 30), '00:00');
    api.get(`/admin/planning?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      .then((r) => {
        const now = Date.now();
        const confirmed = (r.reservations || [])
          .filter((x) => x.status === 'confirmed' && new Date(x.end_at).getTime() > now)
          .sort((a, b) => a.start_at.localeCompare(b.start_at))
          .slice(0, 8);
        setUpcomingRes(confirmed);
      })
      .catch(() => {});
  }, []);

  const loadPushStatus = useCallback(
    () => getAdminPushStatus()
      .then((s) => setPushState((prev) => ({ ...prev, loading: false, subscribed: Boolean(s.subscribed), count: s.count || 0 })))
      .catch(() => setPushState((prev) => ({ ...prev, loading: false }))),
    [],
  );
  useEffect(() => {
    load();
    loadPending();
    loadTasks();
    loadUpcomingReservations();
    loadPushStatus();
  }, [load, loadPending, loadTasks, loadUpcomingReservations, loadPushStatus]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        load();
        loadPending();
        loadTasks();
        loadUpcomingReservations();
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, loadPending, loadTasks, loadUpcomingReservations]);

  const openTaskReservation = async (id) => {
    try {
      const r = await api.get(`/admin/reservations/${id}/events`);
      if (r?.reservation) setSelectedTaskRes(r.reservation);
    } catch {}
  };

  const resolveClaim = async (claimId) => {
    setBusyClaim(claimId);
    try {
      await api.patch(`/admin/claims/${claimId}`, { status: 'resolu' });
      await loadTasks();
    } finally {
      setBusyClaim(null);
    }
  };

  const refundCancelled = async (r) => {
    const amountLabel = eur((r.amount_cents || 0) / 100);
    if (!window.confirm(`Rembourser ${amountLabel} via Stripe pour la réservation ${r.ref || `#${r.id}`} (${r.member_name}) ?`)) {
      return;
    }
    setBusyRefund(r.id);
    try {
      await api.post(`/admin/reservations/${r.id}/refund`);
      toast.ok('Remboursement Stripe effectué', `${r.ref || `#${r.id}`} · ${amountLabel}`);
      await Promise.all([loadTasks(), load()]);
    } catch (err) {
      toast.error('Remboursement impossible', err.message || msg(err.code));
    } finally {
      setBusyRefund(null);
    }
  };

  const dismissCancelledRefund = async (r) => {
    setBusyRefund(r.id);
    try {
      await api.post(`/admin/reservations/${r.id}/refund-dismiss`);
      toast.ok('Annulation clôturée sans remboursement', r.ref || `#${r.id}`);
      await loadTasks();
    } catch (err) {
      toast.error('Erreur', err.message || msg(err.code));
    } finally {
      setBusyRefund(null);
    }
  };

  const cancelDeletionRequest = async (item) => {
    setBusyDeletion(item.id);
    try {
      await api.post(`/admin/users/${item.id}/cancel-deletion`);
      toast.ok('Demande de suppression annulée', item.email);
      await loadTasks();
    } catch (err) {
      toast.error('Erreur', err.message || msg(err.code));
    } finally {
      setBusyDeletion(null);
    }
  };

  const confirmDeleteUser = async (item) => {
    const fullName = `${item.first_name || ''} ${item.last_name || ''}`.trim() || item.email;
    if (!window.confirm(`Supprimer définitivement le compte de ${fullName} (${item.email}) ? Cette action est irréversible.`)) {
      return;
    }
    setBusyDeletion(item.id);
    try {
      await api.del(`/admin/users/${item.id}`, { confirm: 'SUPPRIMER' });
      toast.ok('Compte supprimé', item.email);
      await Promise.all([loadTasks(), load()]);
    } catch (err) {
      toast.error('Suppression impossible', err.message || msg(err.code));
    } finally {
      setBusyDeletion(null);
    }
  };

  const onEnablePush = async () => {
    setPushState((p) => ({ ...p, busy: true, msg: null }));
    try {
      const s = await subscribeAdminPush();
      setPushState({ loading: false, subscribed: Boolean(s.subscribed), count: s.count || 0, busy: false, msg: 'Notifications activées sur cet appareil.' });
    } catch (err) {
      const text = err.message === 'PERMISSION_REFUSEE'
        ? 'Permission refusée dans les réglages du navigateur.'
        : err.message === 'PUSH_NON_SUPPORTE'
          ? 'Sur iPhone, ajoutez d’abord le site à l’écran d’accueil (Partager → Sur l’écran d’accueil) pour activer les notifications.'
          : msg(err.code || err.message);
      setPushState((p) => ({ ...p, busy: false, msg: text }));
    }
  };

  const onDisablePush = async () => {
    setPushState((p) => ({ ...p, busy: true, msg: null }));
    try {
      const s = await unsubscribeAdminPush();
      setPushState({ loading: false, subscribed: Boolean(s.subscribed), count: s.count || 0, busy: false, msg: 'Notifications désactivées sur cet appareil.' });
    } catch (err) {
      setPushState((p) => ({ ...p, busy: false, msg: msg(err.code) }));
    }
  };

  const onTestPush = async () => {
    setPushState((p) => ({ ...p, busy: true, msg: null }));
    try {
      const r = await testAdminPush();
      setPushState((p) => ({
        ...p,
        busy: false,
        msg: r.sent > 0 ? 'Notification de test envoyée.' : 'Aucun appareil actif trouvé.',
      }));
    } catch (err) {
      setPushState((p) => ({ ...p, busy: false, msg: msg(err.code) }));
    }
  };

  // `reconcile` interroge Stripe et crée les réservations si le paiement a bien
  // abouti ; `abandon` clôt la commande sans rien créer.
  const resolveOrder = async (id, action) => {
    setBusyOrder(id); setOrderFeedback(null);
    try {
      const r = await api.post(`/admin/orders/${id}/${action}`);
      setOrderFeedback({
        type: 'ok',
        text: action === 'reconcile'
          ? `Paiement confirmé : ${r.created} réservation${r.created > 1 ? 's' : ''} créée${r.created > 1 ? 's' : ''}.`
          : 'Commande close. Le membre ne voit plus de paiement en cours.',
      });
      await loadPending();
    } catch (err) { setOrderFeedback({ type: 'error', text: msg(err.code) }); }
    setBusyOrder(null);
  };

  if (!d) return <p className="muted">Chargement du tableau de bord…</p>;
  const k = d.kpis;
  const maxBar = Math.max(1, ...d.bookings14.map((b) => b.count));

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Tableau de bord</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>Vue d'ensemble de votre espace</p>
        </div>
        <div className="crm-header-actions">
          <Link className="qa primary" to="/admin/membres?new=1">
            <IconUserPlus size={15} /> Nouveau membre
          </Link>
          <Link className="qa" to="/admin/planning">
            <IconCalendar size={15} /> Voir le planning
          </Link>
          <Link className="qa" to="/admin/espaces">
            <IconBuilding size={15} /> Gérer les espaces
          </Link>
          <Link className="qa" to="/admin/prospects">
            <IconUsers size={15} /> Prospects
          </Link>
        </div>
      </div>

      {!pushState.loading && !pushState.subscribed && (
        <div className="card pwa-push-card">
          <div className="pwa-push-row">
            <div>
              <div className="pwa-push-title">
                Alertes temps réel &amp; PWA
                <span className="badge grey" style={{ marginLeft: 8 }}>Non activé</span>
              </div>
              <p className="muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
                Recevez les alertes de nouvelles réservations directement sur votre téléphone (en plus de contact@cazalia.fr).
              </p>
              {pushState.msg && (
                <p style={{ fontSize: 12, margin: '6px 0 0', color: 'var(--navy-2)', fontWeight: 600 }}>{pushState.msg}</p>
              )}
            </div>
            <div className="pwa-push-actions">
              <button
                type="button"
                className="qa primary"
                disabled={pushState.busy}
                onClick={onEnablePush}
              >
                {pushState.busy ? 'Activation…' : isPushSupported() ? 'Activer les alertes Push' : 'Installer / Activer'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Indicateurs clés */}
      <div className="crm-kpi-grid">
        <Link className="crm-kpi-card" to="/admin/planning" style={{ textDecoration: 'none' }}>
          <div className="crm-kpi-label"><span>Réservations aujourd'hui</span><IconCalendar size={16} /></div>
          <div className="crm-kpi-val">{k.reservations_today}</div>
          <div className="crm-kpi-sub">
            <Delta value={k.reservations_today - k.reservations_yesterday} unit=" vs hier" />
          </div>
        </Link>
        <Link className="crm-kpi-card" to="/admin/planning" style={{ textDecoration: 'none' }}>
          <div className="crm-kpi-label"><span>Taux d'occupation (7 j)</span><IconBarChart size={16} /></div>
          <div className="crm-kpi-val">{k.occupancy7}%</div>
          <div className="crm-kpi-sub">
            <Delta value={k.occupancy7 - k.occupancy_prev7} unit=" pts" />
          </div>
        </Link>
        <Link className="crm-kpi-card" to="/admin/membres" style={{ textDecoration: 'none' }}>
          <div className="crm-kpi-label"><span>Membres actifs (30 j)</span><IconUsers size={16} /></div>
          <div className="crm-kpi-val">{k.active_members}</div>
          <div className="crm-kpi-sub">{k.total_members} au total · +{k.new_members_month} ce mois</div>
        </Link>
        <div className="crm-kpi-card">
          <div className="crm-kpi-label"><span>Encaissé ce mois</span><IconCreditCard size={16} /></div>
          <div className="crm-kpi-val">{eur(k.revenue_month_eur)}</div>
          <div className="crm-kpi-sub">{k.orders_month} paiement{k.orders_month > 1 ? 's' : ''} · net des remboursements</div>
        </div>
      </div>
      {/* Prochaines réservations (style Historique) + Événements du planning */}
      {(() => {
        const totalTasks =
          tasks.cancelled_refunds.length +
          tasks.unqualified_refunds.length +
          tasks.missing_codes.length +
          tasks.open_claims.length +
          tasks.deletion_requests.length;
        const upcomingClosures = tasks.upcoming_closures || [];
        const today = todayStr();
        const tomorrow = addDaysStr(today, 1);
        const fmtShortDate = (iso) => {
          if (!iso) return '';
          const [y, m, day] = iso.split('-').map(Number);
          return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('fr-FR', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            timeZone: 'UTC',
          });
        };

        const tasksCard = (
          <div className="card dash-card-grow">
            <div className="flex-between" style={{ marginBottom: totalTasks > 0 ? 10 : 0 }}>
              <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                {totalTasks > 0
                  ? <IconAlertTriangle size={18} style={{ color: 'var(--amber)' }} />
                  : <IconCheckCircle size={18} style={{ color: 'var(--green)' }} />}
                <span>Tâches à effectuer</span>
                {totalTasks > 0 && <span className="badge" style={{ background: 'rgba(180,83,9,0.14)', color: 'var(--amber)' }}>{totalTasks}</span>}
              </h2>
            </div>
            {totalTasks === 0 ? (
              <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
                Aucune tâche en attente. Tout est à jour !
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {tasks.cancelled_refunds.map((r) => {
                  const ruleLabel = r.window_hours === 48 ? 'Règle 48 h (Open Space)' : 'Règle 24 h';
                  const cancelledByLabel = r.cancelled_by === 'member'
                    ? ' par le membre'
                    : r.cancelled_by === 'admin'
                      ? " par l'admin"
                      : '';
                  return (
                    <div
                      key={`cancelled-refund-${r.id}`}
                      style={{
                        display: 'flex', flexDirection: 'column', gap: 8,
                        padding: '10px 12px', borderRadius: 10, border: '1px solid var(--line)',
                        background: r.in_window ? 'rgba(22, 163, 74, 0.05)' : 'rgba(185, 28, 28, 0.05)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                          Annulation à traiter · <span style={{ fontFamily: 'ui-monospace, monospace' }}>{r.ref || `#${r.id}`}</span> · {eur((r.amount_cents || 0) / 100)}
                        </div>
                        <span className={`badge ${r.in_window ? 'green' : 'red'}`}>
                          {r.in_window ? 'Dans les délais · remboursable' : 'Hors délai · non remboursable'}
                        </span>
                      </div>
                      <div className="muted" style={{ fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <div>
                          {r.member_name}{r.member_email ? ` · ${r.member_email}` : ''}
                        </div>
                        <div>
                          {r.space_name} · {fmtDateTime(r.start_at)} – {fmtTime(r.end_at)}
                        </div>
                        <div>
                          {ruleLabel}{r.hours_before_start != null ? ` · ${r.hours_before_start} h avant le créneau` : ''}
                        </div>
                        <div>
                          {r.created_at ? `Créée le ${fmtDateTime(r.created_at)}` : ''}
                          {r.created_at && r.cancelled_at ? ' · ' : ''}
                          {r.cancelled_at ? `Annulée le ${fmtDateTime(r.cancelled_at)}${cancelledByLabel}` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="small"
                          disabled={busyRefund === r.id}
                          onClick={() => refundCancelled(r)}
                        >
                          Rembourser via Stripe
                        </button>
                        <button
                          type="button"
                          className="outline small"
                          disabled={busyRefund === r.id}
                          onClick={() => dismissCancelledRefund(r)}
                        >
                          Clôturer sans remboursement
                        </button>
                      </div>
                    </div>
                  );
                })}

                {tasks.unqualified_refunds.map((r) => (
                  <div
                    key={`refund-${r.id}`}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                      padding: '10px 12px', borderRadius: 10, border: '1px solid var(--line)',
                      background: 'rgba(180, 83, 9, 0.06)', flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                        Remboursement à qualifier · <span style={{ fontFamily: 'ui-monospace, monospace' }}>{r.ref || `#${r.id}`}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        {r.member_name} · {r.space_name} · {fmtDateTime(r.start_at)} · {eur((r.refunded_cents || r.paid_cents || r.price_cents || 0) / 100)}
                      </div>
                    </div>
                    <button type="button" className="small" onClick={() => openTaskReservation(r.id)}>
                      Qualifier
                    </button>
                  </div>
                ))}

                {tasks.missing_codes.map((r) => (
                  <div
                    key={`codes-${r.id}`}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                      padding: '10px 12px', borderRadius: 10, border: '1px solid var(--line)',
                      background: 'rgba(180, 83, 9, 0.06)', flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                        Codes d&apos;accès manquants · <span style={{ fontFamily: 'ui-monospace, monospace' }}>{r.ref || `#${r.id}`}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        {r.member_name} · {r.space_name} · {fmtDateTime(r.start_at)}
                        {!r.access_pin ? ' · PIN porte manquant' : ''}
                        {!r.voucher_code ? ' · Code Wi-Fi manquant' : ''}
                      </div>
                    </div>
                    <button type="button" className="outline small" onClick={() => openTaskReservation(r.id)}>
                      Ouvrir
                    </button>
                  </div>
                ))}

                {tasks.open_claims.map((c) => (
                  <div
                    key={`claim-${c.id}`}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                      padding: '10px 12px', borderRadius: 10, border: '1px solid var(--line)',
                      background: 'rgba(64, 86, 106, 0.05)', flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                        Réclamation ({c.kind}) · {c.first_name} {c.last_name}
                        {c.reservation_ref ? ` · Réf. ${c.reservation_ref}` : ''}
                      </div>
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        {c.email}{c.phone ? ` · ${c.phone}` : ''} · Pensez à vérifier votre boîte mail
                      </div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        « {c.message} »
                      </div>
                    </div>
                    <button
                      type="button"
                      className="outline small"
                      disabled={busyClaim === c.id}
                      onClick={() => resolveClaim(c.id)}
                    >
                      <IconCheckCircle size={14} /> Marquer traité
                    </button>
                  </div>
                ))}

                {tasks.deletion_requests.map((item) => {
                  const fullName = `${item.first_name || ''} ${item.last_name || ''}`.trim() || item.email;
                  return (
                    <div
                      key={`deletion-${item.id}`}
                      style={{
                        display: 'flex', flexDirection: 'column', gap: 8,
                        padding: '10px 12px', borderRadius: 10, border: '1px solid var(--line)',
                        background: 'rgba(185, 28, 28, 0.05)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                          Demande de suppression de compte ·{' '}
                          <Link to={`/admin/membres/${item.id}`} style={{ color: 'inherit', textDecoration: 'underline' }}>
                            {fullName}
                          </Link>
                        </div>
                        <span className="badge red">Délai 30 j</span>
                      </div>
                      <div className="muted" style={{ fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <div>{item.email}</div>
                        <div>
                          Demandée le {fmtDateTime(item.deletion_requested_at)}
                          {item.deletion_scheduled_at ? ` · Suppression prévue le ${fmtDateTime(item.deletion_scheduled_at)}` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="outline small"
                          disabled={busyDeletion === item.id}
                          onClick={() => cancelDeletionRequest(item)}
                        >
                          Annuler la demande
                        </button>
                        <button
                          type="button"
                          className="danger small"
                          disabled={busyDeletion === item.id}
                          onClick={() => confirmDeleteUser(item)}
                        >
                          Supprimer
                        </button>
                        <Link
                          to={`/admin/membres/${item.id}`}
                          className="outline small"
                          style={{ textDecoration: 'none' }}
                        >
                          Fiche membre
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );

        return (
          <>
            {/* Ligne 1 : Prochaines réservations (gauche) alignée en bas avec Événements + Tâches (droite) */}
            <div className="dash-row-aligned" style={{ marginTop: 16 }}>
              <div className="card dash-card-grow">
                <div className="flex-between" style={{ marginBottom: upcomingRes.length > 0 ? 10 : 0 }}>
                  <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <IconClock size={18} />
                    <span>Prochaines réservations</span>
                    {upcomingRes.length > 0 && <span className="badge">{upcomingRes.length}</span>}
                  </h2>
                  <Link className="outline small" to="/admin/planning" style={{ textDecoration: 'none', fontSize: 12.5, padding: '4px 10px' }}>
                    Planning
                  </Link>
                </div>
                {upcomingRes.length === 0 ? (
                  <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
                    Aucune réservation à venir dans les 30 prochains jours.
                  </p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Référence</th>
                          <th>Membre</th>
                          <th>Espace &amp; Créneau</th>
                          <th>Statut</th>
                        </tr>
                      </thead>
                      <tbody>
                        {upcomingRes.map((r) => {
                          const dateKey = parisDateKey(r.start_at);
                          const dayLabel = dateKey === today
                            ? "Aujourd'hui"
                            : dateKey === tomorrow
                              ? 'Demain'
                              : fmtShortDate(dateKey);
                          return (
                            <tr key={r.id} className="row-clickable" onClick={() => openTaskReservation(r.id)}>
                              <td>
                                <span className="badge grey" style={{ fontFamily: 'ui-monospace, monospace' }}>
                                  {r.ref || `#${r.id}`}
                                </span>
                              </td>
                              <td>
                                <strong>{r.member_name}</strong>
                              </td>
                              <td>
                                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  <span className="dot" style={{ background: r.space_color }} />
                                  {r.space_name}
                                </strong>
                                {r.seats > 1 && <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>· {r.seats} pl.</span>}
                                <div className="muted" style={{ fontSize: 12 }}>
                                  {dayLabel} · {fmtTime(r.start_at)} → {fmtTime(r.end_at)}
                                </div>
                              </td>
                              <td>
                                <span className={`badge ${r.was_moved ? 'amber' : 'green'}`}>
                                  {r.was_moved ? 'Déplacée' : 'Confirmée'}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="dash-col-stack">
                <div className="card">
                  <div className="flex-between" style={{ marginBottom: upcomingClosures.length > 0 ? 10 : 0 }}>
                    <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <IconCalendar size={18} />
                      <span>Événements du planning</span>
                      {upcomingClosures.length > 0 && (
                        <span className="badge">{upcomingClosures.length}</span>
                      )}
                    </h2>
                    <Link className="outline small" to="/admin/planning" style={{ textDecoration: 'none', fontSize: 12.5, padding: '4px 10px' }}>
                      Planning
                    </Link>
                  </div>
                  {upcomingClosures.length === 0 ? (
                    <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
                      Aucune fermeture ni événement spécial à venir.
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {upcomingClosures.map((c) => {
                        const isEvent = c.kind === 'special_event';
                        const sameDay = c.start_date === c.end_date;
                        const ongoing = c.start_date <= today && today <= c.end_date;
                        return (
                          <Link
                            key={`closure-${c.id}`}
                            to={`/admin/planning?date=${encodeURIComponent(c.start_date)}`}
                            style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                              padding: '10px 12px', borderRadius: 10, border: '1px solid var(--line)',
                              background: isEvent ? 'rgba(64, 86, 106, 0.05)' : 'rgba(184, 95, 62, 0.06)',
                              textDecoration: 'none', color: 'inherit', flexWrap: 'wrap',
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontWeight: 600, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span className="badge" style={{
                                  fontSize: 10.5,
                                  background: isEvent ? 'rgba(64, 86, 106, 0.14)' : 'rgba(184, 95, 62, 0.16)',
                                  color: isEvent ? 'var(--navy-2)' : 'var(--accent)',
                                }}>
                                  {isEvent ? 'Événement spécial' : 'Fermeture'}
                                </span>
                                <span>
                                  {sameDay
                                    ? fmtShortDate(c.start_date)
                                    : `Du ${fmtShortDate(c.start_date)} au ${fmtShortDate(c.end_date)}`}
                                </span>
                                {ongoing && (
                                  <span className="badge" style={{ fontSize: 10, background: 'rgba(180,83,9,0.14)', color: 'var(--amber)' }}>
                                    En cours
                                  </span>
                                )}
                              </div>
                              <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                                {c.start_time && c.end_time ? `${c.start_time} – ${c.end_time}` : 'Journée complète'}
                                {c.space_name ? ` · ${c.space_name}` : ''}
                                {c.reason ? ` · ${c.reason}` : ''}
                              </div>
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>

                {tasksCard}
              </div>
            </div>

            {pending.length > 0 && (
              <div className="card" style={{ marginTop: 16 }}>
                <h2 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconAlertTriangle size={18} style={{ color: 'var(--amber)' }} />
                  <span>{pending.length} paiement{pending.length > 1 ? 's' : ''} en attente depuis plus de 15 minutes</span>
                </h2>
                <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                  Le membre voit « paiement en cours de traitement » tant que la commande reste ouverte.
                  <strong> Réconcilier</strong> interroge Stripe et crée les réservations si le paiement a bien abouti.
                  <strong> Clore</strong> ferme la commande sans rien créer.
                </p>
                {orderFeedback && <div className={`alert ${orderFeedback.type === 'ok' ? 'ok' : 'error'}`}>{orderFeedback.text}</div>}
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Membre</th><th>Depuis</th><th>Montant</th><th></th></tr></thead>
                    <tbody>
                      {pending.map((o) => (
                        <tr key={o.id}>
                          <td>{o.member_name}<div className="muted seats">{o.member_email}</div></td>
                          <td className="muted">{daysAgo(o.created_at)} · {fmtTime(o.created_at)}</td>
                          <td>{eur((o.total_cents || 0) / 100)}</td>
                          <td style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                            <button className="small" disabled={busyOrder === o.id} onClick={() => resolveOrder(o.id, 'reconcile')}>
                              <IconCheckCircle size={14} /> Réconcilier
                            </button>
                            <button className="outline small" disabled={busyOrder === o.id} onClick={() => resolveOrder(o.id, 'abandon')}>
                              Clore
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Ligne 2 : Réservations 14 j (gauche) alignée en haut et en bas avec Nouveaux membres (droite) */}
            <div className="dash-row-aligned" style={{ marginTop: 16 }}>
              <Link className="card dash-card-grow" to="/admin/planning" style={{ textDecoration: 'none', color: 'inherit' }}>
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconBarChart size={17} /> Réservations - 14 derniers jours
                </h2>
                <div className="bars">
                  {d.bookings14.map((b, i) => (
                    <div key={i} className="bar-wrap" title={`${b.count} réservation(s)`}>
                      <div className="bar" style={{ height: `${(b.count / maxBar) * 100}%` }} />
                    </div>
                  ))}
                </div>
                <div className="xaxis">
                  {d.bookings14.map((b, i) => <span key={i} className="xt">{b.label}</span>)}
                </div>
              </Link>

              <div className="card dash-card-grow">
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconUsers size={17} /> Nouveaux membres
                </h2>
                {d.recent_members.map((m) => (
                  <Link key={m.id} className="mem" to={`/admin/membres?open=${m.id}`}>
                    <span>{m.display_name}</span>
                    <span className="muted" style={{ fontSize: 12 }}>{daysAgo(m.created_at)}</span>
                  </Link>
                ))}
                {d.recent_members.length === 0 && <p className="muted">Aucun membre pour le moment.</p>}
              </div>
            </div>

            {/* Ligne 3 : Occupation par espace */}
            <div style={{ marginTop: 16 }}>
              <Link className="card" to="/admin/planning" style={{ display: 'block', textDecoration: 'none', color: 'inherit' }}>
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconBuilding size={17} /> Occupation par espace (7 j)
                </h2>
                <div className="occ">
                  {d.occupancy_by_space.map((s) => (
                    <div key={s.id} className="occ-row">
                      <span className="occ-name"><span className="dot" style={{ background: s.color }} />{s.name}</span>
                      <span className="track"><span className="fill" style={{ width: `${s.pct}%` }} /></span>
                      <span className="pct">{s.pct}%</span>
                    </div>
                  ))}
                  {d.occupancy_by_space.length === 0 && <p className="muted">Aucun espace actif.</p>}
                </div>
              </Link>
            </div>
          </>
        );
      })()}

      {selectedTaskRes && (
        <ReservationDetail
          reservation={selectedTaskRes}
          onClose={() => setSelectedTaskRes(null)}
          onChanged={(opts) => {
            loadTasks();
            loadUpcomingReservations();
            load();
            if (!opts?.keepOpen) setSelectedTaskRes(null);
          }}
        />
      )}
    </div>
  );
}
