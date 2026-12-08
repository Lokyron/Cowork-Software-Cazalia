import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { api, msg } from '../api.js';
import { fmtTime, toDate } from '../time.js';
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
  const [d, setD] = useState(null);
  // Commandes restées en attente : le webhook Stripe n'a jamais abouti, ou le
  // paiement n'a pas été mené à son terme. Elles sont annoncées au membre comme
  // « paiement en cours de traitement », d'où la nécessité de pouvoir trancher.
  const [pending, setPending] = useState([]);
  const [busyOrder, setBusyOrder] = useState(null);
  const [orderFeedback, setOrderFeedback] = useState(null);
  const [pushState, setPushState] = useState({ loading: true, subscribed: false, count: 0, busy: false, msg: null });

  const loadPending = useCallback(
    () => api.get('/admin/orders/pending').then((r) => setPending(r.orders || [])).catch(() => {}),
    [],
  );
  const loadPushStatus = useCallback(
    () => getAdminPushStatus()
      .then((s) => setPushState((prev) => ({ ...prev, loading: false, subscribed: Boolean(s.subscribed), count: s.count || 0 })))
      .catch(() => setPushState((prev) => ({ ...prev, loading: false }))),
    [],
  );
  useEffect(() => {
    api.get('/admin/dashboard').then(setD).catch(() => {});
    loadPending();
    loadPushStatus();
  }, [loadPending, loadPushStatus]);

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

      <div className="card pwa-push-card">
        <div className="pwa-push-row">
          <div>
            <div className="pwa-push-title">
              Alertes temps réel &amp; PWA
              <span className={`badge ${pushState.subscribed ? 'green' : 'grey'}`} style={{ marginLeft: 8 }}>
                {pushState.subscribed ? `Actif (${pushState.count})` : 'Non activé'}
              </span>
            </div>
            <p className="muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
              Recevez les alertes de nouvelles réservations directement sur votre téléphone (en plus de contact@cazalia.fr).
            </p>
            {pushState.msg && (
              <p style={{ fontSize: 12, margin: '6px 0 0', color: 'var(--navy-2)', fontWeight: 600 }}>{pushState.msg}</p>
            )}
          </div>
          <div className="pwa-push-actions">
            {!pushState.subscribed ? (
              <button
                type="button"
                className="qa primary"
                disabled={pushState.busy || pushState.loading}
                onClick={onEnablePush}
              >
                {pushState.busy ? 'Activation…' : isPushSupported() ? 'Activer les alertes Push' : 'Installer / Activer'}
              </button>
            ) : (
              <>
                <button type="button" className="qa" disabled={pushState.busy} onClick={onTestPush}>
                  Tester
                </button>
                <button type="button" className="qa" disabled={pushState.busy} onClick={onDisablePush}>
                  Désactiver
                </button>
              </>
            )}
          </div>
        </div>
      </div>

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

      {/* Réservations 14 j + occupation par espace */}
      <div className="dash-row2" style={{ marginTop: 16 }}>
        <Link className="card" to="/admin/planning" style={{ textDecoration: 'none', color: 'inherit' }}>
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

        <Link className="card" to="/admin/planning" style={{ textDecoration: 'none', color: 'inherit' }}>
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

      {/* Prochaines réservations + membres */}
      <div className="dash-row2" style={{ marginTop: 16 }}>
        <div className="card">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <IconClock size={17} /> Prochaines réservations aujourd'hui
          </h2>
          {d.upcoming_today.length === 0 && <p className="muted">Aucune réservation à venir aujourd'hui.</p>}
          {d.upcoming_today.map((r) => (
            <Link key={r.id} className="li" to="/admin/planning">
              <span className="li-time">{fmtTime(r.start_at)}</span>
              <span className="dot" style={{ background: r.space_color }} />
              <span className="li-main">{r.space_name}</span>
              <span className="li-sub">{r.member_name}</span>
            </Link>
          ))}
        </div>

        <div className="card">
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
    </div>
  );
}
