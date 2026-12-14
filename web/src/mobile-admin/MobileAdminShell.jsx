import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, msg } from '../api.js';
import { fmtDateTime, fmtTime } from '../time.js';
import { registerServiceWorker } from '../lib/pushClient.js';
import { useToast } from '../components/Toast.jsx';
import BookingModal from '../components/BookingModal.jsx';
import AdminCartModal from '../components/AdminCartModal.jsx';
import ClosuresModal from '../components/ClosuresModal.jsx';
import CreateMemberModal from '../components/CreateMemberModal.jsx';
import ReservationDetail from '../components/ReservationDetail.jsx';
import {
  IconArrowLeft,
  IconCalendar,
  IconCalendarOff,
  IconCheckCircle,
  IconCreditCard,
  IconDashboard,
  IconPlus,
  IconSettings,
  IconUserPlus,
  IconUsers,
  IconX,
} from '../components/Icons.jsx';
import './mobile-admin.css';

const eur = (cents) =>
  `${((Number(cents) || 0) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

const HEADER_ROUTES = [
  { match: /^\/admin\/membres\/\d+/, kicker: 'Clientèle', title: 'Fiche membre', isSub: true, tab: 'clients', backTo: '/admin/membres' },
  { match: /^\/admin\/membres/, kicker: 'Clientèle', title: 'Membres & Prospects', isSub: false, tab: 'clients' },
  { match: /^\/admin\/prospects/, kicker: 'Clientèle', title: 'Prospects', isSub: true, tab: 'clients', backTo: '/admin/membres' },
  { match: /^\/admin\/planning/, kicker: 'Planning', title: 'Agenda tactile', isSub: false, tab: 'planning' },
  { match: /^\/admin\/historique/, kicker: 'Opérations', title: 'Historique', isSub: true, tab: 'tools', backTo: '/admin/outils' },
  { match: /^\/admin\/espaces/, kicker: 'Offre', title: 'Espaces & Tarifs', isSub: true, tab: 'tools', backTo: '/admin/outils' },
  { match: /^\/admin\/codes-promo/, kicker: 'Offre', title: 'Codes promo', isSub: true, tab: 'tools', backTo: '/admin/outils' },
  { match: /^\/admin\/emails/, kicker: 'Communication', title: 'E-mails', isSub: true, tab: 'tools', backTo: '/admin/outils' },
  { match: /^\/admin\/photos/, kicker: 'Contenu', title: 'Photos & Cadrage', isSub: true, tab: 'tools', backTo: '/admin/outils' },
  { match: /^\/admin\/corbeille/, kicker: 'Système', title: 'Corbeille', isSub: true, tab: 'tools', backTo: '/admin/outils' },
  { match: /^\/admin\/maj/, kicker: 'Système', title: 'Mises à jour', isSub: true, tab: 'tools', backTo: '/admin/outils' },
  { match: /^\/admin\/outils/, kicker: 'Administration', title: 'Outils & Réglages', isSub: false, tab: 'tools' },
  { match: /^\/admin\/?$/, kicker: 'Cazalia · Boutonnet', title: 'Cockpit du jour', isSub: false, tab: 'home' },
];

function CazaliaMark() {
  return (
    <svg width="20" height="20" viewBox="102 143 164 158" fill="none" aria-hidden="true">
      <path d="M246.029 274.642C245.229 278.232 243.369 281.562 241.089 284.472C235.449 291.692 227.219 296.662 218.409 299.172C210.409 301.442 201.949 301.782 193.669 300.842C192.839 300.752 192.589 299.662 193.299 299.232L202.229 293.802C204.169 292.632 206.039 291.342 208.039 290.272C210.119 289.172 212.209 288.582 214.469 288.022C220.719 286.492 226.499 283.092 230.899 278.392C233.499 275.602 235.739 271.732 234.009 268.102C233.229 266.462 231.679 265.262 229.909 264.882C222.989 263.392 217.379 273.542 213.199 277.592C192.769 297.442 160.749 309.182 134.239 294.102C119.809 285.892 109.799 272.072 105.169 256.252C100.659 240.832 100.969 223.732 106.059 208.082C114.269 182.732 149.539 157.542 164.319 147.892C169.549 144.482 175.079 142.782 180.339 143.022C189.169 143.392 196.009 148.692 202.259 154.112C208.689 159.412 215.149 164.812 221.479 170.152C222.412 170.946 223.429 171.796 224.529 172.702C229.119 176.542 234.839 181.332 240.039 186.212C244.879 190.752 247.549 196.472 247.559 202.332C247.559 207.262 245.629 211.812 242.099 215.132C235.029 221.802 224.649 221.272 215.669 213.782C213.079 211.622 210.919 209.722 209.029 208.052C205.439 204.872 202.339 202.142 197.489 198.722C183.829 189.082 163.309 192.592 151.749 206.532C143.079 217.002 139.339 232.542 142.229 246.112C145.329 260.632 155.699 273.372 170.849 281.382C171.379 281.652 171.279 282.432 170.699 282.562C165.569 283.732 159.859 284.112 153.939 282.882C153.932 282.882 153.922 282.879 153.909 282.872C152.119 282.492 150.489 281.572 149.149 280.322C139.709 271.502 133.269 260.562 130.719 248.562C127.099 231.592 131.809 212.152 142.689 199.022C158.339 180.132 185.389 175.782 204.269 189.102C209.659 192.892 213.139 195.982 216.819 199.222C218.749 200.932 220.739 202.682 223.199 204.732C224.789 206.062 230.269 210.112 234.029 206.572C235.489 205.192 235.789 203.512 235.789 202.342C235.789 199.812 234.409 197.062 231.989 194.802C227.039 190.152 221.459 185.492 216.969 181.732C215.862 180.812 214.836 179.952 213.889 179.152C207.579 173.822 201.119 168.432 194.709 163.132L194.609 163.052C189.719 158.812 184.909 154.992 179.849 154.782C179.696 154.776 179.546 154.772 179.399 154.772C176.049 154.772 172.869 156.372 170.749 157.742C148.679 172.162 123.019 193.922 117.249 211.702C109.789 234.702 114.099 265.632 135.799 281.112C148.079 289.872 163.339 291.112 177.429 286.352C184.389 283.992 190.899 280.392 196.799 276.032C202.999 271.452 207.559 265.732 213.089 260.492C218.609 255.252 224.719 251.492 232.639 253.422C237.089 254.512 241.079 257.342 243.579 261.182C245.739 264.522 246.769 268.592 246.369 272.552C246.296 273.259 246.182 273.956 246.029 274.642Z" fill="#C5A682" />
      <path d="M263.179 225.892L263.109 225.832C261.159 224.552 258.639 224.192 256.379 224.862L231.239 232.442C227.789 233.472 225.849 236.662 226.729 239.862C227.589 242.962 230.939 245.142 234.489 244.922C246.589 244.152 250.999 255.822 251.179 256.312C251.659 257.662 252.599 258.822 253.879 259.682C255.149 260.522 256.709 260.982 258.279 260.982C258.486 260.982 258.712 260.976 258.959 260.962C262.519 260.672 265.189 258.152 265.289 254.972L266.129 231.342C266.199 229.232 265.099 227.202 263.179 225.892Z" fill="#FFFFFF" />
    </svg>
  );
}

function IconBell({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

function IconCart({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="21" r="1" />
      <circle cx="20" cy="21" r="1" />
      <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
    </svg>
  );
}

export default function MobileAdminShell({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [quickOpen, setQuickOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [showBooking, setShowBooking] = useState(false);
  const [showCart, setShowCart] = useState(false);
  const [showNewMember, setShowNewMember] = useState(false);
  const [showClosures, setShowClosures] = useState(false);

  const [tasks, setTasks] = useState({ unqualified_refunds: [], missing_codes: [], open_claims: [] });
  const [pendingOrders, setPendingOrders] = useState([]);
  const [selectedTaskRes, setSelectedTaskRes] = useState(null);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    document.body.classList.add('m-admin-active');
    registerServiceWorker().catch(() => {});
    return () => {
      document.body.classList.remove('m-admin-active');
    };
  }, []);

  const loadTasksSummary = useCallback(() => {
    api.get('/admin/tasks')
      .then((r) => setTasks({
        unqualified_refunds: r.unqualified_refunds || [],
        missing_codes: r.missing_codes || [],
        open_claims: r.open_claims || [],
      }))
      .catch(() => {});
    api.get('/admin/orders/pending')
      .then((r) => setPendingOrders(r.orders || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadTasksSummary();
  }, [loadTasksSummary, location.pathname]);

  const tasksCount =
    tasks.unqualified_refunds.length +
    tasks.missing_codes.length +
    tasks.open_claims.length +
    pendingOrders.length;

  const routeMeta = HEADER_ROUTES.find((r) => r.match.test(location.pathname)) || {
    kicker: 'Administration',
    title: 'Gérance',
    isSub: false,
    tab: 'home',
  };

  const openTaskReservation = async (id) => {
    try {
      const r = await api.get(`/admin/reservations/${id}/events`);
      if (r?.reservation) {
        setTasksOpen(false);
        setSelectedTaskRes(r.reservation);
      }
    } catch (err) {
      toast.error('Impossible d’ouvrir', msg(err.code));
    }
  };

  const resolveOrder = async (id, action) => {
    setBusyId(`order-${id}`);
    try {
      const r = await api.post(`/admin/orders/${id}/${action}`);
      toast.ok(
        action === 'reconcile' ? 'Paiement réconcilié' : 'Commande close',
        action === 'reconcile'
          ? `${r.created} réservation${r.created > 1 ? 's' : ''} créée${r.created > 1 ? 's' : ''}.`
          : 'Le membre ne voit plus de paiement en cours.',
      );
      loadTasksSummary();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    } finally {
      setBusyId(null);
    }
  };

  const resolveClaim = async (claimId) => {
    setBusyId(`claim-${claimId}`);
    try {
      await api.patch(`/admin/claims/${claimId}`, { status: 'resolu' });
      toast.ok('Réclamation traitée');
      loadTasksSummary();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    } finally {
      setBusyId(null);
    }
  };

  const regenCodes = async (resId) => {
    setBusyId(`codes-${resId}`);
    try {
      await api.post(`/admin/reservations/${resId}/codes/regenerate`);
      toast.ok('Codes générés', 'PIN porte & Wi-Fi UniFi créés');
      loadTasksSummary();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="m-admin">
      <header className="m-header">
        <div className="m-header-left">
          {routeMeta.isSub ? (
            <button
              type="button"
              className="m-header-back"
              onClick={() => navigate(routeMeta.backTo || -1)}
              aria-label="Retour"
            >
              <IconArrowLeft size={17} />
            </button>
          ) : (
            <div className="m-header-logo" onClick={() => navigate('/admin')}>
              <CazaliaMark />
            </div>
          )}
          <div className="m-header-title-wrap">
            <div className="m-header-kicker">{routeMeta.kicker}</div>
            <div className="m-header-title">{routeMeta.title}</div>
          </div>
        </div>

        <div className="m-header-actions">
          <button
            type="button"
            className="m-icon-btn"
            onClick={() => { loadTasksSummary(); setTasksOpen(true); }}
            aria-label="Tâches en attente"
            title="Tâches en attente"
          >
            <IconBell size={18} />
            {tasksCount > 0 && <span className="m-dot-badge">{tasksCount}</span>}
          </button>
          <button
            type="button"
            className="m-icon-btn"
            onClick={() => setShowCart(true)}
            aria-label="Panier multi-espaces"
            title="Panier multi-espaces"
          >
            <IconCart size={18} />
          </button>
        </div>
      </header>

      <main className="m-main">{children}</main>

      <nav className="m-tabbar" aria-label="Navigation administration">
        <button
          type="button"
          className={`m-tab-item ${routeMeta.tab === 'home' && !routeMeta.isSub ? 'active' : ''}`}
          onClick={() => navigate('/admin')}
        >
          <IconDashboard size={20} />
          <span>Cockpit</span>
        </button>

        <button
          type="button"
          className={`m-tab-item ${routeMeta.tab === 'planning' && !routeMeta.isSub ? 'active' : ''}`}
          onClick={() => navigate('/admin/planning')}
        >
          <IconCalendar size={20} />
          <span>Planning</span>
        </button>

        <button
          type="button"
          className="m-tab-fab"
          onClick={() => setQuickOpen(true)}
          aria-label="Actions rapides"
        >
          <IconPlus size={24} />
        </button>

        <button
          type="button"
          className={`m-tab-item ${routeMeta.tab === 'clients' && !routeMeta.isSub ? 'active' : ''}`}
          onClick={() => navigate('/admin/membres')}
        >
          <IconUsers size={20} />
          <span>Clients</span>
        </button>

        <button
          type="button"
          className={`m-tab-item ${routeMeta.tab === 'tools' || routeMeta.isSub ? 'active' : ''}`}
          onClick={() => navigate('/admin/outils')}
        >
          <IconSettings size={20} />
          <span>Outils</span>
        </button>
      </nav>

      {/* Quick Actions Bottom Sheet */}
      {quickOpen && (
        <div className="m-sheet-backdrop" onClick={() => setQuickOpen(false)}>
          <div className="m-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-handle" />
            <div className="m-sheet-header">
              <h2>Action rapide</h2>
              <button type="button" className="m-icon-btn" onClick={() => setQuickOpen(false)} aria-label="Fermer">
                <IconX size={16} />
              </button>
            </div>
            <div className="m-sheet-body">
              <div className="m-tools-grid">
                <button
                  type="button"
                  className="m-tool-tile"
                  onClick={() => { setQuickOpen(false); setShowBooking(true); }}
                >
                  <div className="m-tool-ico" style={{ background: 'var(--m-accent-soft)', color: 'var(--m-accent-dark)', borderColor: 'transparent' }}>
                    <IconPlus size={19} />
                  </div>
                  <div><strong>Réserver</strong><span>Créer une réservation</span></div>
                </button>
                <button
                  type="button"
                  className="m-tool-tile"
                  onClick={() => { setQuickOpen(false); setShowCart(true); }}
                >
                  <div className="m-tool-ico">
                    <IconCreditCard size={19} />
                  </div>
                  <div><strong>Panier</strong><span>Multi-espaces pour client</span></div>
                </button>
                <button
                  type="button"
                  className="m-tool-tile"
                  onClick={() => { setQuickOpen(false); setShowNewMember(true); }}
                >
                  <div className="m-tool-ico">
                    <IconUserPlus size={19} />
                  </div>
                  <div><strong>Nouveau membre</strong><span>Créer un compte client</span></div>
                </button>
                <button
                  type="button"
                  className="m-tool-tile"
                  onClick={() => { setQuickOpen(false); setShowClosures(true); }}
                >
                  <div className="m-tool-ico">
                    <IconCalendarOff size={19} />
                  </div>
                  <div><strong>Fermeture</strong><span>Jour fermé / événement</span></div>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tasks Drawer Bottom Sheet */}
      {tasksOpen && (
        <div className="m-sheet-backdrop" onClick={() => setTasksOpen(false)}>
          <div className="m-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-handle" />
            <div className="m-sheet-header">
              <h2>Tâches en attente ({tasksCount})</h2>
              <button type="button" className="m-icon-btn" onClick={() => setTasksOpen(false)} aria-label="Fermer">
                <IconX size={16} />
              </button>
            </div>
            <div className="m-sheet-body">
              {tasksCount === 0 ? (
                <div className="m-card" style={{ textAlign: 'center', color: 'var(--m-muted)', fontSize: 13 }}>
                  Aucune tâche en attente. Tout est à jour !
                </div>
              ) : (
                <>
                  {pendingOrders.map((o) => (
                    <div key={`ord-${o.id}`} className="m-task-card pending">
                      <div className="m-task-head">
                        <div>
                          <div className="m-task-title">Paiement Stripe en attente · {eur(o.total_cents)}</div>
                          <div className="m-task-meta">{o.member_name} · {fmtTime(o.created_at)}</div>
                        </div>
                        <span className="m-badge red">&gt; 15 min</span>
                      </div>
                      <div className="m-task-actions">
                        <button
                          type="button"
                          className="m-btn sm"
                          disabled={busyId === `order-${o.id}`}
                          onClick={() => resolveOrder(o.id, 'reconcile')}
                        >
                          Réconcilier
                        </button>
                        <button
                          type="button"
                          className="m-btn outline sm"
                          disabled={busyId === `order-${o.id}`}
                          onClick={() => resolveOrder(o.id, 'abandon')}
                        >
                          Clore
                        </button>
                      </div>
                    </div>
                  ))}

                  {tasks.unqualified_refunds.map((r) => (
                    <div key={`ref-${r.id}`} className="m-task-card">
                      <div className="m-task-head">
                        <div>
                          <div className="m-task-title">
                            Remboursement à qualifier · <span className="m-mono">{r.ref || `#${r.id}`}</span>
                          </div>
                          <div className="m-task-meta">
                            {r.member_name} · {r.space_name} · {fmtDateTime(r.start_at)}
                          </div>
                        </div>
                        <button type="button" className="m-btn sm" onClick={() => openTaskReservation(r.id)}>
                          Qualifier
                        </button>
                      </div>
                    </div>
                  ))}

                  {tasks.missing_codes.map((r) => (
                    <div key={`cod-${r.id}`} className="m-task-card">
                      <div className="m-task-head">
                        <div>
                          <div className="m-task-title">
                            Codes d&apos;accès manquants · <span className="m-mono">{r.ref || `#${r.id}`}</span>
                          </div>
                          <div className="m-task-meta">
                            {r.member_name} · {r.space_name} · {fmtDateTime(r.start_at)}
                          </div>
                        </div>
                      </div>
                      <div className="m-task-actions">
                        <button
                          type="button"
                          className="m-btn sm"
                          disabled={busyId === `codes-${r.id}`}
                          onClick={() => regenCodes(r.id)}
                        >
                          Générer PIN &amp; Wi-Fi
                        </button>
                        <button type="button" className="m-btn outline sm" onClick={() => openTaskReservation(r.id)}>
                          Ouvrir
                        </button>
                      </div>
                    </div>
                  ))}

                  {tasks.open_claims.map((c) => (
                    <div key={`cl-${c.id}`} className="m-task-card claim">
                      <div className="m-task-head">
                        <div>
                          <div className="m-task-title">
                            Réclamation ({c.kind}) · {c.first_name} {c.last_name}
                          </div>
                          <div className="m-task-meta">« {c.message} »</div>
                        </div>
                      </div>
                      <div className="m-task-actions">
                        <button
                          type="button"
                          className="m-btn outline sm"
                          disabled={busyId === `claim-${c.id}`}
                          onClick={() => resolveClaim(c.id)}
                        >
                          <IconCheckCircle size={14} /> Marquer traité
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showBooking && (
        <BookingModal
          mode="admin"
          onClose={() => setShowBooking(false)}
          onCreated={() => { setShowBooking(false); loadTasksSummary(); }}
        />
      )}

      {showCart && (
        <AdminCartModal
          onClose={() => setShowCart(false)}
          onCreated={() => loadTasksSummary()}
        />
      )}

      {showNewMember && (
        <CreateMemberModal
          onClose={() => setShowNewMember(false)}
          onCreated={() => { setShowNewMember(false); navigate('/admin/membres'); }}
        />
      )}

      {showClosures && (
        <ClosuresModal
          onClose={() => setShowClosures(false)}
          onChanged={() => loadTasksSummary()}
        />
      )}

      {selectedTaskRes && (
        <ReservationDetail
          reservation={selectedTaskRes}
          onClose={() => setSelectedTaskRes(null)}
          onChanged={(opts) => {
            loadTasksSummary();
            if (!opts?.keepOpen) setSelectedTaskRes(null);
          }}
        />
      )}
    </div>
  );
}
