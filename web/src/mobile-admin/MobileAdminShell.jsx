import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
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
  { match: /^\/admin\/facturation/, kicker: 'Opérations', title: 'Facturation Qonto', isSub: true, tab: 'tools', backTo: '/admin/outils' },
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
    <img
      src="/images/favicon.svg"
      alt="Cazalia"
      style={{ width: 28, height: 28, display: 'block' }}
    />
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

  const [tasks, setTasks] = useState({ unqualified_refunds: [], missing_codes: [], open_claims: [], deletion_requests: [] });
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
        deletion_requests: r.deletion_requests || [],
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
    tasks.deletion_requests.length +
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

  const cancelDeletionRequest = async (item) => {
    setBusyId(`del-cancel-${item.id}`);
    try {
      await api.post(`/admin/users/${item.id}/cancel-deletion`);
      toast.ok('Demande de suppression annulée', item.email);
      loadTasksSummary();
    } catch (err) {
      toast.error('Erreur', err.message || msg(err.code));
    } finally {
      setBusyId(null);
    }
  };

  const confirmDeleteUser = async (item) => {
    const fullName = `${item.first_name || ''} ${item.last_name || ''}`.trim() || item.email;
    if (!window.confirm(`Supprimer définitivement le compte de ${fullName} (${item.email}) ? Cette action est irréversible.`)) {
      return;
    }
    setBusyId(`del-${item.id}`);
    try {
      await api.del(`/admin/users/${item.id}`, { confirm: 'SUPPRIMER' });
      toast.ok('Compte supprimé', item.email);
      loadTasksSummary();
    } catch (err) {
      toast.error('Suppression impossible', err.message || msg(err.code));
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

                  {tasks.deletion_requests.map((item) => {
                    const fullName = `${item.first_name || ''} ${item.last_name || ''}`.trim() || item.email;
                    return (
                      <div key={`del-${item.id}`} className="m-task-card">
                        <div className="m-task-head">
                          <div>
                            <div className="m-task-title">
                              Suppression de compte ·{' '}
                              <Link
                                to={`/admin/membres/${item.id}`}
                                onClick={() => setTasksOpen(false)}
                                style={{ color: 'inherit', textDecoration: 'underline' }}
                              >
                                {fullName}
                              </Link>
                            </div>
                            <div className="m-task-meta">
                              {item.email} · Demandée le {fmtDateTime(item.deletion_requested_at)}
                              {item.deletion_scheduled_at ? ` · Prévue le ${fmtDateTime(item.deletion_scheduled_at)}` : ''}
                            </div>
                          </div>
                          <span className="m-badge red">Délai 30 j</span>
                        </div>
                        <div className="m-task-actions">
                          <button
                            type="button"
                            className="m-btn outline sm"
                            disabled={busyId === `del-cancel-${item.id}` || busyId === `del-${item.id}`}
                            onClick={() => cancelDeletionRequest(item)}
                          >
                            Annuler la demande
                          </button>
                          <button
                            type="button"
                            className="m-btn danger sm"
                            disabled={busyId === `del-cancel-${item.id}` || busyId === `del-${item.id}`}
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
