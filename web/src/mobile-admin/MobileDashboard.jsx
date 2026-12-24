import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, msg } from '../api.js';
import { addDaysStr, fmtDateTime, fmtTime, parisDateKey, parisLocalToUtcIso, toDate, todayStr } from '../time.js';
import { useToast } from '../components/Toast.jsx';
import ActionButton from '../components/ActionButton.jsx';
import ReservationDetail from '../components/ReservationDetail.jsx';
import ClosuresModal from '../components/ClosuresModal.jsx';
import {
  getAdminPushStatus,
  isPushSupported,
  subscribeAdminPush,
} from '../lib/pushClient.js';
import {
  IconBarChart,
  IconCalendar,
  IconCheckCircle,
  IconCreditCard,
  IconKey,
  IconUsers,
  IconWifi,
} from '../components/Icons.jsx';

const eur = (n) => `${Number(n || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

const daysAgo = (created) => {
  const n = Math.floor((Date.now() - toDate(created).getTime()) / 86_400_000);
  return n <= 0 ? "aujourd'hui" : n === 1 ? 'hier' : `il y a ${n} j`;
};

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

export default function MobileDashboard() {
  const navigate = useNavigate();
  const { toast } = useToast();

  const [d, setD] = useState(null);
  const [pending, setPending] = useState([]);
  const [tasks, setTasks] = useState({
    cancelled_refunds: [],
    unqualified_refunds: [],
    missing_codes: [],
    open_claims: [],
    upcoming_closures: [],
    deletion_requests: [],
  });
  const [upcomingRes, setUpcomingRes] = useState([]);
  const [selectedRes, setSelectedRes] = useState(null);
  const [showClosures, setShowClosures] = useState(false);

  const [busyClaim, setBusyClaim] = useState(null);
  const [busyOrder, setBusyOrder] = useState(null);
  const [busyCodes, setBusyCodes] = useState(null);
  const [busyRefund, setBusyRefund] = useState(null);
  const [busyDeletion, setBusyDeletion] = useState(null);
  const [orderFeedback, setOrderFeedback] = useState(null);
  const [pushState, setPushState] = useState({
    loading: true,
    subscribed: false,
    count: 0,
    busy: false,
    msg: null,
  });

  const loadDashboard = useCallback(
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
      .then((s) => setPushState((prev) => ({
        ...prev,
        loading: false,
        subscribed: Boolean(s.subscribed),
        count: s.count || 0,
      })))
      .catch(() => setPushState((prev) => ({ ...prev, loading: false }))),
    [],
  );

  const reloadAll = useCallback(() => {
    loadDashboard();
    loadPending();
    loadTasks();
    loadUpcomingReservations();
  }, [loadDashboard, loadPending, loadTasks, loadUpcomingReservations]);

  useEffect(() => {
    reloadAll();
    loadPushStatus();
  }, [reloadAll, loadPushStatus]);

  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState === 'visible') reloadAll();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, [reloadAll]);

  const openTaskReservation = async (id) => {
    try {
      const r = await api.get(`/admin/reservations/${id}/events`);
      if (r?.reservation) setSelectedRes(r.reservation);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    }
  };

  const resolveClaim = async (claimId) => {
    setBusyClaim(claimId);
    try {
      await api.patch(`/admin/claims/${claimId}`, { status: 'resolu' });
      toast.ok('Réclamation traitée');
      await loadTasks();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    } finally {
      setBusyClaim(null);
    }
  };

  const regenCodes = async (resId) => {
    setBusyCodes(resId);
    try {
      await api.post(`/admin/reservations/${resId}/codes/regenerate`);
      toast.ok('Codes générés', 'PIN porte & Wi-Fi UniFi créés');
      await Promise.all([loadTasks(), loadUpcomingReservations()]);
    } catch (err) {
      toast.error('Génération impossible', msg(err.code));
    } finally {
      setBusyCodes(null);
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
      await Promise.all([loadTasks(), loadDashboard()]);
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
      await Promise.all([loadTasks(), loadDashboard()]);
    } catch (err) {
      toast.error('Suppression impossible', err.message || msg(err.code));
    } finally {
      setBusyDeletion(null);
    }
  };

  const resolveOrder = async (id, action) => {
    setBusyOrder(id);
    setOrderFeedback(null);
    try {
      const r = await api.post(`/admin/orders/${id}/${action}`);
      const text = action === 'reconcile'
        ? `Paiement confirmé : ${r.created} réservation${r.created > 1 ? 's' : ''} créée${r.created > 1 ? 's' : ''}.`
        : 'Commande close. Le membre ne voit plus de paiement en cours.';
      setOrderFeedback({ type: 'ok', text });
      toast.ok(action === 'reconcile' ? 'Paiement réconcilié' : 'Commande close', text);
      await Promise.all([loadPending(), loadDashboard(), loadUpcomingReservations()]);
    } catch (err) {
      setOrderFeedback({ type: 'error', text: msg(err.code) });
      toast.error('Erreur', msg(err.code));
    } finally {
      setBusyOrder(null);
    }
  };

  const onEnablePush = async () => {
    setPushState((p) => ({ ...p, busy: true, msg: null }));
    try {
      const s = await subscribeAdminPush();
      setPushState({
        loading: false,
        subscribed: Boolean(s.subscribed),
        count: s.count || 0,
        busy: false,
        msg: 'Notifications activées sur cet appareil.',
      });
      toast.ok('Alertes Push activées');
    } catch (err) {
      const text = err.message === 'PERMISSION_REFUSEE'
        ? 'Permission refusée dans les réglages du navigateur.'
        : err.message === 'PUSH_NON_SUPPORTE'
          ? 'Sur iPhone, ajoutez d’abord le site à l’écran d’accueil (Partager → Sur l’écran d’accueil) pour activer les notifications.'
          : msg(err.code || err.message);
      setPushState((p) => ({ ...p, busy: false, msg: text }));
    }
  };

  const copyCode = (label, value, e) => {
    e.stopPropagation();
    if (navigator.clipboard) navigator.clipboard.writeText(value).catch(() => {});
    toast.ok(`${label} copié`, value);
  };

  if (!d) {
    return (
      <div className="m-card" style={{ textAlign: 'center', color: 'var(--m-muted)', padding: '28px 16px' }}>
        Chargement du tableau de bord…
      </div>
    );
  }

  const k = d.kpis;
  const maxBar = Math.max(1, ...(d.bookings14 || []).map((b) => b.count));
  const totalTasks =
    pending.length +
    tasks.cancelled_refunds.length +
    tasks.unqualified_refunds.length +
    tasks.missing_codes.length +
    tasks.open_claims.length +
    tasks.deletion_requests.length;

  const deltaToday = k.reservations_today - k.reservations_yesterday;
  const deltaOcc = k.occupancy7 - k.occupancy_prev7;
  const today = todayStr();
  const tomorrow = addDaysStr(today, 1);
  const upcomingClosures = tasks.upcoming_closures || [];

  return (
    <>
      {!pushState.loading && !pushState.subscribed && (
        <div className="m-push-banner">
          <div className="m-push-banner-txt">
            <strong>Alertes Push &amp; PWA</strong>
            <span>Recevez chaque réservation en temps réel sur ce mobile.</span>
            {pushState.msg && (
              <span style={{ color: '#F5F1EA', fontWeight: 600, opacity: 1, marginTop: 4 }}>{pushState.msg}</span>
            )}
          </div>
          <button
            type="button"
            className="m-btn accent sm"
            disabled={pushState.busy}
            onClick={onEnablePush}
            style={{ flexShrink: 0 }}
          >
            {pushState.busy ? 'Activation…' : isPushSupported() ? 'Activer' : 'Installer'}
          </button>
        </div>
      )}

      {/* KPI 2x2 Grid */}
      <div className="m-kpi-grid">
        <button type="button" className="m-kpi-card" onClick={() => navigate('/admin/planning')}>
          <div className="m-kpi-top">
            <span>Aujourd&apos;hui</span>
            <IconCalendar size={15} />
          </div>
          <div className="m-kpi-val">{k.reservations_today}</div>
          <div className={`m-kpi-sub ${deltaToday > 0 ? 'up' : deltaToday < 0 ? 'down' : ''}`}>
            {deltaToday === 0 ? '= stable vs hier' : `${deltaToday > 0 ? '+' : ''}${deltaToday} vs hier`}
          </div>
        </button>

        <button type="button" className="m-kpi-card" onClick={() => navigate('/admin/planning')}>
          <div className="m-kpi-top">
            <span>Occupation 7j</span>
            <IconBarChart size={15} />
          </div>
          <div className="m-kpi-val">{k.occupancy7}%</div>
          <div className={`m-kpi-sub ${deltaOcc > 0 ? 'up' : deltaOcc < 0 ? 'down' : ''}`}>
            {deltaOcc === 0 ? '= stable' : `${deltaOcc > 0 ? '+' : ''}${deltaOcc} pts`}
          </div>
        </button>

        <button type="button" className="m-kpi-card" onClick={() => navigate('/admin/membres')}>
          <div className="m-kpi-top">
            <span>Membres actifs</span>
            <IconUsers size={15} />
          </div>
          <div className="m-kpi-val">{k.active_members}</div>
          <div className="m-kpi-sub">
            {k.total_members} au total · +{k.new_members_month} ce mois
          </div>
        </button>

        <button type="button" className="m-kpi-card" onClick={() => navigate('/admin/historique')}>
          <div className="m-kpi-top">
            <span>Encaissé ce mois</span>
            <IconCreditCard size={15} />
          </div>
          <div className="m-kpi-val">{eur(k.revenue_month_eur)}</div>
          <div className="m-kpi-sub">
            {k.orders_month} paiement{k.orders_month > 1 ? 's' : ''} nets
          </div>
        </button>
      </div>

      {/* À traiter maintenant */}
      <div className="m-section-head">
        <div className="m-section-title">
          À traiter maintenant
          {totalTasks > 0
            ? <span className="m-badge amber">{totalTasks}</span>
            : <span className="m-badge green">À jour</span>}
        </div>
      </div>

      {orderFeedback && (
        <div className={`alert ${orderFeedback.type === 'ok' ? 'ok' : 'error'}`} style={{ marginBottom: 10 }}>
          {orderFeedback.text}
        </div>
      )}

      {totalTasks === 0 ? (
        <div className="m-card" style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>
          Aucune tâche en attente. Tout est à jour !
        </div>
      ) : (
        <>
          {pending.map((o) => (
            <div key={`pending-${o.id}`} className="m-task-card pending">
              <div className="m-task-head">
                <div>
                  <div className="m-task-title">
                    Paiement Stripe en attente · {eur((o.total_cents || 0) / 100)}
                  </div>
                  <div className="m-task-meta">
                    {o.member_name} · {daysAgo(o.created_at)} · {fmtTime(o.created_at)}
                  </div>
                </div>
                <span className="m-badge red">&gt; 15 min</span>
              </div>
              <div className="m-task-actions">
                <ActionButton
                  className="m-btn sm"
                  loadingLabel="Réconciliation…"
                  successLabel="Réconcilié"
                  celebrate
                  disabled={busyOrder === o.id}
                  onClick={() => resolveOrder(o.id, 'reconcile')}
                >
                  <IconCheckCircle size={14} /> Réconcilier
                </ActionButton>
                <button
                  type="button"
                  className="m-btn outline sm"
                  disabled={busyOrder === o.id}
                  onClick={() => resolveOrder(o.id, 'abandon')}
                >
                  Clore
                </button>
              </div>
            </div>
          ))}

          {tasks.cancelled_refunds.map((r) => {
            const ruleLabel = r.window_hours === 48 ? 'Règle 48 h (Open Space)' : 'Règle 24 h';
            const cancelledByLabel = r.cancelled_by === 'member'
              ? ' par le membre'
              : r.cancelled_by === 'admin'
                ? " par l'admin"
                : '';
            return (
              <div key={`cancelled-refund-${r.id}`} className="m-task-card">
                <div className="m-task-head">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="m-task-title">
                      Annulation à traiter · <span className="m-mono">{r.ref || `#${r.id}`}</span> · {eur((r.amount_cents || 0) / 100)}
                    </div>
                  </div>
                  <span className={`m-badge ${r.in_window ? 'green' : 'red'}`} style={{ flexShrink: 0 }}>
                    {r.in_window ? 'Dans les délais · remboursable' : 'Hors délai · non remboursable'}
                  </span>
                </div>
                <div className="m-task-meta" style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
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
                <div className="m-task-actions">
                  <button
                    type="button"
                    className="m-btn sm"
                    disabled={busyRefund === r.id}
                    onClick={() => refundCancelled(r)}
                  >
                    Rembourser via Stripe
                  </button>
                  <button
                    type="button"
                    className="m-btn outline sm"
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
            <div key={`refund-${r.id}`} className="m-task-card">
              <div className="m-task-head">
                <div>
                  <div className="m-task-title">
                    Remboursement à qualifier · <span className="m-mono">{r.ref || `#${r.id}`}</span>
                  </div>
                  <div className="m-task-meta">
                    {r.member_name} · {r.space_name} · {fmtDateTime(r.start_at)} · {eur((r.refunded_cents || r.paid_cents || r.price_cents || 0) / 100)}
                  </div>
                </div>
                <button type="button" className="m-btn sm" onClick={() => openTaskReservation(r.id)}>
                  Qualifier
                </button>
              </div>
            </div>
          ))}

          {tasks.missing_codes.map((r) => (
            <div key={`codes-${r.id}`} className="m-task-card">
              <div className="m-task-head">
                <div>
                  <div className="m-task-title">
                    Codes d&apos;accès manquants · <span className="m-mono">{r.ref || `#${r.id}`}</span>
                  </div>
                  <div className="m-task-meta">
                    {r.member_name} · {r.space_name} · {fmtDateTime(r.start_at)}
                    {!r.access_pin ? ' · PIN porte manquant' : ''}
                    {!r.voucher_code ? ' · Code Wi-Fi manquant' : ''}
                  </div>
                </div>
              </div>
              <div className="m-task-actions">
                <ActionButton
                  className="m-btn sm"
                  loadingLabel="Génération…"
                  successLabel="Codes prêts"
                  disabled={busyCodes === r.id}
                  onClick={() => regenCodes(r.id)}
                >
                  Générer PIN &amp; Wi-Fi
                </ActionButton>
                <button type="button" className="m-btn outline sm" onClick={() => openTaskReservation(r.id)}>
                  Ouvrir
                </button>
              </div>
            </div>
          ))}

          {tasks.open_claims.map((c) => (
            <div key={`claim-${c.id}`} className="m-task-card claim">
              <div className="m-task-head">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="m-task-title">
                    Réclamation ({c.kind}) · {c.first_name} {c.last_name}
                    {c.reservation_ref ? ` · Réf. ${c.reservation_ref}` : ''}
                  </div>
                  <div className="m-task-meta">
                    {c.email}{c.phone ? ` · ${c.phone}` : ''}
                  </div>
                  <div className="m-task-meta" style={{ marginTop: 2 }}>
                    « {c.message} »
                  </div>
                </div>
              </div>
              <div className="m-task-actions">
                <ActionButton
                  className="m-btn outline sm"
                  loadingLabel="Traitement…"
                  successLabel="Traité"
                  celebrate
                  disabled={busyClaim === c.id}
                  onClick={() => resolveClaim(c.id)}
                >
                  <IconCheckCircle size={14} /> Marquer traité
                </ActionButton>
              </div>
            </div>
          ))}

          {tasks.deletion_requests.map((item) => {
            const fullName = `${item.first_name || ''} ${item.last_name || ''}`.trim() || item.email;
            return (
              <div key={`deletion-${item.id}`} className="m-task-card">
                <div className="m-task-head">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="m-task-title">
                      Suppression de compte ·{' '}
                      <Link to={`/admin/membres/${item.id}`} style={{ color: 'inherit', textDecoration: 'underline' }}>
                        {fullName}
                      </Link>
                    </div>
                  </div>
                  <span className="m-badge red" style={{ flexShrink: 0 }}>Délai 30 j</span>
                </div>
                <div className="m-task-meta" style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div>{item.email}</div>
                  <div>
                    Demandée le {fmtDateTime(item.deletion_requested_at)}
                    {item.deletion_scheduled_at ? ` · Prévue le ${fmtDateTime(item.deletion_scheduled_at)}` : ''}
                  </div>
                </div>
                <div className="m-task-actions">
                  <button
                    type="button"
                    className="m-btn outline sm"
                    disabled={busyDeletion === item.id}
                    onClick={() => cancelDeletionRequest(item)}
                  >
                    Annuler la demande
                  </button>
                  <button
                    type="button"
                    className="m-btn danger sm"
                    disabled={busyDeletion === item.id}
                    onClick={() => confirmDeleteUser(item)}
                  >
                    Supprimer
                  </button>
                </div>
              </div>
            );
          })}
        </>
      )}

      {/* Prochaines réservations */}
      <div className="m-section-head">
        <div className="m-section-title">Prochaines réservations</div>
        <button type="button" className="m-section-link" onClick={() => navigate('/admin/planning')}>
          Voir planning →
        </button>
      </div>

      {upcomingRes.length === 0 ? (
        <div className="m-card" style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>
          Aucune réservation à venir dans les 30 prochains jours.
        </div>
      ) : (
        upcomingRes.map((r) => {
          const dayKey = parisDateKey(r.start_at);
          const dayLabel = dayKey === today ? "Aujourd'hui" : dayKey === tomorrow ? 'Demain' : fmtShortDate(dayKey);
          return (
            <div
              key={r.id}
              className="m-arrival-card"
              onClick={() => (r.start_at && r.space_id ? setSelectedRes(r) : openTaskReservation(r.id))}
            >
              <div className="m-arrival-top">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span className="m-space-dot" style={{ background: r.space_color || 'var(--m-navy)' }} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {r.member_name}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>
                      {r.space_name}{r.seats > 1 ? ` · ${r.seats} pl.` : ''}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, flexShrink: 0 }}>
                  <span style={{ fontSize: 11, fontWeight: 600, color: dayKey === today ? 'var(--m-accent)' : 'var(--m-navy-mid)' }}>
                    {dayLabel}
                  </span>
                  <span className="m-arrival-time">
                    {fmtTime(r.start_at)}–{fmtTime(r.end_at)}
                  </span>
                </div>
              </div>

              {('access_pin' in r || 'voucher_code' in r) && (
                <div className="m-code-pills" onClick={(e) => e.stopPropagation()}>
                  {r.access_pin ? (
                    <button
                      type="button"
                      className="m-code-chip"
                      onClick={(e) => copyCode('PIN porte', r.access_pin, e)}
                    >
                      <IconKey size={13} /> {r.access_pin}
                    </button>
                  ) : (
                    <span className="m-badge amber">PIN manquant</span>
                  )}
                  {r.voucher_code ? (
                    <button
                      type="button"
                      className="m-code-chip"
                      onClick={(e) => copyCode('Wi-Fi', r.voucher_code, e)}
                    >
                      <IconWifi size={13} /> {r.voucher_code}
                    </button>
                  ) : (
                    <span className="m-badge amber">Wi-Fi manquant</span>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}

      {/* Événements & Fermetures */}
      <div className="m-section-head">
        <div className="m-section-title">
          Événements &amp; Fermetures
          {upcomingClosures.length > 0 && <span className="m-badge navy">{upcomingClosures.length}</span>}
        </div>
        <button type="button" className="m-section-link" onClick={() => setShowClosures(true)}>
          Gérer
        </button>
      </div>

      <div className="m-card">
        {upcomingClosures.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>
            Aucune fermeture ni événement spécial à venir.
          </div>
        ) : (
          upcomingClosures.map((c, idx) => {
            const isEvent = c.kind === 'special_event';
            const sameDay = c.start_date === c.end_date;
            const ongoing = c.start_date <= today && today <= c.end_date;
            return (
              <div
                key={`closure-${c.id}`}
                onClick={() => navigate(`/admin/planning?date=${encodeURIComponent(c.start_date)}`)}
                style={{
                  padding: '8px 0',
                  borderBottom: idx < upcomingClosures.length - 1 ? '1px solid var(--m-line)' : 'none',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`m-badge ${isEvent ? 'navy' : 'accent'}`}>
                    {isEvent ? 'Événement' : 'Fermeture'}
                  </span>
                  <strong style={{ fontSize: 12.5, color: 'var(--m-navy)' }}>
                    {sameDay ? fmtShortDate(c.start_date) : `Du ${fmtShortDate(c.start_date)} au ${fmtShortDate(c.end_date)}`}
                  </strong>
                  {ongoing && <span className="m-badge amber">En cours</span>}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 3 }}>
                  {c.start_time && c.end_time ? `${c.start_time} – ${c.end_time}` : 'Journée complète'}
                  {c.space_name ? ` · ${c.space_name}` : ''}
                  {c.reason ? ` · ${c.reason}` : ''}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Activité 14 derniers jours & Occupation */}
      <div className="m-section-head">
        <div className="m-section-title">Activité 14 derniers jours</div>
      </div>

      <div className="m-card">
        <div className="m-bars-14">
          {(d.bookings14 || []).map((b, i) => {
            const pct = Math.round((b.count / maxBar) * 100);
            return (
              <div
                key={i}
                className={`m-bar-col ${i === d.bookings14.length - 1 ? 'today' : ''}`}
                onClick={() => toast.info(`${b.label}`, `${b.count} réservation(s)`)}
              >
                <div className="m-bar-fill" style={{ height: `${pct}%` }} />
                <span className="m-bar-lbl">{i === d.bookings14.length - 1 ? 'Auj' : ''}</span>
              </div>
            );
          })}
        </div>

        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--m-line)' }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--m-navy-mid)', marginBottom: 4 }}>
            Occupation par espace (7 j)
          </div>
          {(d.occupancy_by_space || []).length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--m-muted)' }}>Aucun espace actif.</div>
          ) : (
            d.occupancy_by_space.map((s) => (
              <div key={s.id} className="m-occ-row">
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <span className="m-space-dot" style={{ background: s.color, marginRight: 5 }} />
                  {s.name}
                </span>
                <div className="m-occ-track">
                  <div className="m-occ-fill" style={{ width: `${s.pct}%`, background: s.color }} />
                </div>
                <span className="m-mono" style={{ textAlign: 'right', fontWeight: 600 }}>{s.pct}%</span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Nouveaux membres */}
      <div className="m-section-head">
        <div className="m-section-title">Nouveaux membres</div>
        <button type="button" className="m-section-link" onClick={() => navigate('/admin/membres')}>
          Tous →
        </button>
      </div>

      <div className="m-card">
        {(d.recent_members || []).length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--m-muted)' }}>Aucun membre pour le moment.</div>
        ) : (
          d.recent_members.map((m, idx) => (
            <div
              key={m.id}
              onClick={() => navigate(`/admin/membres/${m.id}`)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 0',
                borderBottom: idx < d.recent_members.length - 1 ? '1px solid var(--m-line)' : 'none',
                cursor: 'pointer',
                fontSize: 13,
              }}
            >
              <strong style={{ color: 'var(--m-navy)' }}>{m.display_name}</strong>
              <span style={{ fontSize: 11.5, color: 'var(--m-muted)' }}>{daysAgo(m.created_at)}</span>
            </div>
          ))
        )}
      </div>

      {selectedRes && (
        <ReservationDetail
          reservation={selectedRes}
          onClose={() => setSelectedRes(null)}
          onChanged={(opts) => {
            reloadAll();
            if (!opts?.keepOpen) setSelectedRes(null);
          }}
        />
      )}

      {showClosures && (
        <ClosuresModal
          onClose={() => setShowClosures(false)}
          onChanged={() => reloadAll()}
        />
      )}
    </>
  );
}
