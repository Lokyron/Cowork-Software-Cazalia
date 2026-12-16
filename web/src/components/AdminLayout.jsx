import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { registerServiceWorker } from '../lib/pushClient.js';
import { useIsMobile } from '../mobile-admin/useIsMobile.js';
import MobileAdminShell from '../mobile-admin/MobileAdminShell.jsx';
import {
  IconArrowLeft,
  IconBuilding,
  IconCalendar,
  IconClock,
  IconDashboard,
  IconFileText,
  IconImage,
  IconLogOut,
  IconMail,
  IconMenu,
  IconSettings,
  IconSparkles,
  IconTag,
  IconTrash,
  IconUsers,
  IconX,
} from './Icons.jsx';

const NAV_GROUPS = [
  {
    label: 'Opérations',
    items: [
      { to: '/admin', end: true, label: 'Tableau de bord', Icon: IconDashboard },
      { to: '/admin/planning', label: 'Planning', Icon: IconCalendar },
      { to: '/admin/historique', label: 'Historique', Icon: IconClock },
      { to: '/admin/facturation', label: 'Facturation Qonto', Icon: IconFileText },
    ],
  },
  {
    label: 'Clientèle',
    items: [
      { to: '/admin/membres', label: 'Membres', Icon: IconUsers },
      { to: '/admin/prospects', label: 'Prospects', Icon: IconSparkles },
    ],
  },
  {
    label: 'Offre & Contenu',
    items: [
      { to: '/admin/espaces', label: 'Espaces', Icon: IconBuilding },
      { to: '/admin/codes-promo', label: 'Codes promo', Icon: IconTag },
      { to: '/admin/emails', label: 'E-mails', Icon: IconMail },
      { to: '/admin/photos', label: 'Photos', Icon: IconImage },
    ],
  },
  {
    label: 'Système',
    items: [
      { to: '/admin/corbeille', label: 'Corbeille', Icon: IconTrash },
      { to: '/admin/maj', label: 'Mises à jour', Icon: IconSettings },
      { to: '/mon-espace', label: 'Vue membre', Icon: IconArrowLeft },
    ],
  },
];

const ROUTE_TITLES = [
  { match: /^\/admin\/membres\/\d+/, label: 'Fiche client', parent: { to: '/admin/membres', label: 'Membres' } },
  { match: /^\/admin\/membres/, label: 'Membres' },
  { match: /^\/admin\/planning/, label: 'Planning' },
  { match: /^\/admin\/historique/, label: 'Historique' },
  { match: /^\/admin\/facturation/, label: 'Facturation Qonto' },
  { match: /^\/admin\/espaces/, label: 'Espaces' },
  { match: /^\/admin\/prospects/, label: 'Prospects' },
  { match: /^\/admin\/codes-promo/, label: 'Codes promo' },
  { match: /^\/admin\/emails/, label: 'E-mails' },
  { match: /^\/admin\/photos/, label: 'Photos' },
  { match: /^\/admin\/corbeille/, label: 'Corbeille' },
  { match: /^\/admin\/maj/, label: 'Mises à jour' },
  { match: /^\/admin/, label: 'Tableau de bord' },
];

export default function AdminLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const isMobile = useIsMobile();

  useEffect(() => {
    registerServiceWorker().catch(() => {});
  }, []);

  if (isMobile) {
    return (
      <MobileAdminShell>
        <Outlet />
      </MobileAdminShell>
    );
  }

  const current = ROUTE_TITLES.find((r) => r.match.test(location.pathname)) || { label: 'Administration' };
  const initials = (user?.display_name || 'AD')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] || '')
    .join('')
    .toUpperCase();

  const onLogout = async () => {
    setMobileOpen(false);
    await logout();
    navigate('/');
  };

  return (
    <div className="admin-shell">
      {mobileOpen && <div className="admin-backdrop" onClick={() => setMobileOpen(false)} />}

      <aside className={`admin-sidebar ${mobileOpen ? 'open' : ''}`}>
        <div className="admin-sidebar-brand">
          <Link to="/" className="brand" onClick={() => setMobileOpen(false)}>
            <img src="/images/logo-lockup-white.svg" className="brand-lockup" alt="Cazalia" style={{ height: 32 }} />
          </Link>
          <span className="admin-pill">Admin</span>
        </div>

        <nav className="admin-sidebar-nav" onClick={() => setMobileOpen(false)}>
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="admin-nav-group">
              <div className="admin-nav-group-label">{group.label}</div>
              {group.items.map(({ to, end, label, Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) => `admin-nav-item ${isActive ? 'active' : ''}`}
                >
                  <Icon size={16} />
                  <span>{label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="admin-sidebar-footer">
          <div className="admin-avatar-sm">{initials}</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="admin-footer-name">{user?.display_name || 'Admin'}</div>
            <div className="admin-footer-role">Administrateur</div>
          </div>
          <button className="admin-logout-btn" onClick={onLogout} title="Déconnexion" aria-label="Déconnexion">
            <IconLogOut size={16} />
          </button>
        </div>
      </aside>

      <div className="admin-main-wrap">
        <header className="admin-topbar">
          <div className="admin-topbar-left">
            <button
              type="button"
              className="admin-burger"
              aria-label="Ouvrir le menu"
              onClick={() => setMobileOpen((o) => !o)}
            >
              {mobileOpen ? <IconX size={18} /> : <IconMenu size={18} />}
            </button>
            <div className="admin-breadcrumb">
              <span>Administration</span>
              <span>/</span>
              {current.parent && (
                <>
                  <Link to={current.parent.to} className="admin-breadcrumb-link">{current.parent.label}</Link>
                  <span>/</span>
                </>
              )}
              <strong>{current.label}</strong>
            </div>
          </div>
          <div className="admin-topbar-right">
            <Link to="/mon-compte" className="admin-topbar-user">{user?.display_name}</Link>
          </div>
        </header>

        <main className="admin-content">
          <Outlet />
        </main>

        <nav className="admin-mobile-tabbar" aria-label="Navigation mobile">
          <NavLink to="/admin" end className={({ isActive }) => `admin-tab-item ${isActive ? 'active' : ''}`}>
            <IconDashboard size={19} />
            <span>Aujourd'hui</span>
          </NavLink>
          <NavLink to="/admin/planning" className={({ isActive }) => `admin-tab-item ${isActive ? 'active' : ''}`}>
            <IconCalendar size={19} />
            <span>Planning</span>
          </NavLink>
          <NavLink to="/admin/historique" className={({ isActive }) => `admin-tab-item ${isActive ? 'active' : ''}`}>
            <IconClock size={19} />
            <span>Historique</span>
          </NavLink>
          <NavLink to="/admin/membres" className={({ isActive }) => `admin-tab-item ${isActive ? 'active' : ''}`}>
            <IconUsers size={19} />
            <span>Membres</span>
          </NavLink>
        </nav>
      </div>
    </div>
  );
}
