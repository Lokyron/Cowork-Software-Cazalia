import { useEffect, useState } from 'react';
import { Routes, Route, Navigate, NavLink, useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import { useCart } from './cart.jsx';
import Background from './components/Background.jsx';
import TwoFactorBanner from './components/TwoFactorBanner.jsx';
import EmailVerifyBanner from './components/EmailVerifyBanner.jsx';
import CompleteProfileModal from './components/CompleteProfileModal.jsx';
import CookieBanner from './components/CookieBanner.jsx';
import HelpBubble from './components/HelpBubble.jsx';
import PoweredBy from './components/PoweredBy.jsx';
import { openCookieBanner, trackPageView } from './lib/analytics.js';
import Landing from './pages/Landing.jsx';
import Login from './pages/Login.jsx';
import Rejoindre from './pages/Rejoindre.jsx';
import AdminPromos from './pages/AdminPromos.jsx';
import Cgu from './pages/Cgu.jsx';
import Cgv from './pages/Cgv.jsx';
import Reclamation from './pages/Reclamation.jsx';
import Newsletter from './pages/Newsletter.jsx';
import ResetPassword from './pages/ResetPassword.jsx';
import VerifyEmail from './pages/VerifyEmail.jsx';
import ForcePasswordChange from './pages/ForcePasswordChange.jsx';
import Booking from './pages/Booking.jsx';
import Pricing from './pages/Pricing.jsx';
import TestCheckoutFlow from './pages/TestCheckoutFlow.jsx';
import MemberDashboard from './pages/MemberDashboard.jsx';
import MemberPayments from './pages/MemberPayments.jsx';
import MemberSubscription from './pages/MemberSubscription.jsx';
import AccountSettings from './pages/AccountSettings.jsx';
import ForgotPassword from './pages/ForgotPassword.jsx';
import MemberPlanning from './pages/MemberPlanning.jsx';
import AdminDashboard from './pages/AdminDashboard.jsx';
import AdminSpaces from './pages/AdminSpaces.jsx';
import AdminMembers from './pages/AdminMembers.jsx';
import AdminMemberDetail from './pages/AdminMemberDetail.jsx';
import AdminLayout from './components/AdminLayout.jsx';
import AdminPlanning from './pages/AdminPlanning.jsx';
import AdminHistory from './pages/AdminHistory.jsx';
import AdminProspects from './pages/AdminProspects.jsx';
import AdminEmails from './pages/AdminEmails.jsx';
import AdminPhotos from './pages/AdminPhotos.jsx';
import AdminTrash from './pages/AdminTrash.jsx';
import AdminUpdate from './pages/AdminUpdate.jsx';
import AdminQonto from './pages/AdminQonto.jsx';
import NotFound from './pages/NotFound.jsx';
import { RouteSeo } from './components/Seo.jsx';
import { useIsMobile } from './mobile-admin/useIsMobile.js';
import MobileDashboard from './mobile-admin/MobileDashboard.jsx';
import MobilePlanning from './mobile-admin/MobilePlanning.jsx';
import MobileHistory from './mobile-admin/MobileHistory.jsx';
import MobileSpaces from './mobile-admin/MobileSpaces.jsx';
import MobileClients from './mobile-admin/MobileClients.jsx';
import MobileMemberDetail from './mobile-admin/MobileMemberDetail.jsx';
import MobilePromos from './mobile-admin/MobilePromos.jsx';
import MobileEmails from './mobile-admin/MobileEmails.jsx';
import MobilePhotos from './mobile-admin/MobilePhotos.jsx';
import MobileTools from './mobile-admin/MobileTools.jsx';
import { ToastProvider } from './components/Toast.jsx';

// Barre de navigation de l'application (utilisateur connecté).
function Nav() {
  const { user, logout } = useAuth();
  const { cart } = useCart();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  const close = () => setOpen(false);
  const onLogout = async () => {
    close();
    await logout();
    navigate('/');
  };
  return (
    <header className="nav">
      <Link to="/" className="brand" onClick={close}>
        <img src="/images/logo-lockup-white.svg" className="brand-lockup" alt="Cazalia" />
      </Link>
      <button className="nav-back" onClick={() => { close(); navigate(-1); }} title="Revenir à la page précédente">
        ← <span className="nav-back-label">Retour</span>
      </button>
      <button
        className="nav-burger"
        aria-label="Menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? '✕' : '☰'}
      </button>
      <div className={`nav-collapse ${open ? 'open' : ''}`}>
        <nav onClick={close}>
          <NavLink to="/mon-espace">Mon espace</NavLink>
          {user.role !== 'admin' && (
            <>
              <NavLink to="/reserver">Réserver</NavLink>
              <NavLink to="/mon-abonnement">Abonnement</NavLink>
              <NavLink to="/mon-planning">Mon planning</NavLink>
              <NavLink to="/mes-paiements">Mes paiements</NavLink>
            </>
          )}
          <NavLink to="/mon-compte">Mon compte</NavLink>
          {user.role === 'admin' && (
            <>
              <span className="sep" />
              <NavLink to="/admin" end>Tableau de bord</NavLink>
              <NavLink to="/admin/planning">Planning</NavLink>
              <NavLink to="/admin/historique">Historique</NavLink>
              <NavLink to="/admin/espaces">Espaces</NavLink>
              <NavLink to="/admin/membres">Membres</NavLink>
              <NavLink to="/admin/prospects">Prospects</NavLink>
              <NavLink to="/admin/codes-promo">Codes promo</NavLink>
              <NavLink to="/admin/emails">E-mails</NavLink>
              <NavLink to="/admin/facturation">Facturation Qonto</NavLink>
              <NavLink to="/admin/photos">Photos</NavLink>
              <NavLink to="/admin/maj">Mises à jour</NavLink>
            </>
          )}
        </nav>
        <div className="user">
          <span>{user.display_name}{user.role === 'admin' ? ' · admin' : ''}</span>
          <Link
            to="/reserver"
            className="nav-cart"
            onClick={close}
            aria-label={cart.count > 0 ? `Panier (${cart.count})` : 'Panier'}
            title="Mon panier"
          >
            🛒
            {cart.count > 0 && <span className="nav-cart-badge">{cart.count}</span>}
          </Link>
          <button className="ghost" onClick={onLogout}>Déconnexion</button>
        </div>
      </div>
    </header>
  );
}

function safeNextPath(search) {
  const next = new URLSearchParams(search).get('next');
  return next && next.startsWith('/') && !next.startsWith('//') ? next : null;
}

function Guard({ children, admin }) {
  const { user } = useAuth();
  const location = useLocation();
  if (user === undefined) return <div className="center muted">Chargement…</div>;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (admin && user.role !== 'admin') return <Navigate to="/reserver" replace />;
  return children;
}

function AdminView({ desktop, mobile }) {
  const isMobile = useIsMobile();
  return isMobile ? mobile : desktop;
}

// Enveloppe les pages applicatives dans le conteneur centré.
const Shell = ({ children }) => <main className="container">{children}</main>;

// Pied de page global (présent sur toutes les pages hors landing, qui a le sien).
function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="footer-main">
        <nav className="footer-links">
          <Link to="/cgu/">Mentions légales</Link>
          <a href="#cookies" onClick={(e) => { e.preventDefault(); openCookieBanner(); }}>Cookies</a>
          <Link to="/newsletter/">Newsletter</Link>
        </nav>
        <span className="muted">© {new Date().getFullYear()} Cazalia</span>
      </div>
      <PoweredBy />
    </footer>
  );
}

export default function App() {
  const { user } = useAuth();
  const location = useLocation();

  useEffect(() => {
    trackPageView(location.pathname + location.search);
  }, [location.pathname, location.search]);

  // La landing (/) et les pages publiques (/rejoindre, /cgu, etc.) ont leur propre
  // présentation ; on masque la nav applicative.
  const normalizedPath = location.pathname.length > 1 ? location.pathname.replace(/\/+$/, '') : location.pathname;
  const isLanding = normalizedPath === '/';
  const isAdminRoute = normalizedPath.startsWith('/admin');
  const isPublic = isLanding || ['/rejoindre', '/cgu', '/mentions-legales', '/cgv', '/reclamation', '/newsletter', '/tarifs', '/test-checkout-flow'].includes(normalizedPath);

  // Compte créé par l'admin : changement de mot de passe forcé avant tout accès.
  if (user && user.must_change_password) {
    return (
      <>
        <Background />
        <main className="container"><ForcePasswordChange /></main>
      </>
    );
  }

  return (
    <ToastProvider>
      <Background />
      {!isPublic && !isAdminRoute && <Nav />}
      {!isPublic && user && user.role !== 'admin' && user.email_verified === false && location.pathname !== '/verifier-email' && <EmailVerifyBanner />}
      {!isPublic && user && !user.totp_enabled && <TwoFactorBanner />}
      {/* Doit rester AVANT <Routes> : l'effet d'une page (ex. NotFound) passe après. */}
      <RouteSeo />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/rejoindre" element={<Shell><Rejoindre /></Shell>} />
        <Route path="/tarifs" element={<Pricing />} />
        {/* Maquette isolée du tunnel d'achat unifié (prototype, hors production). */}
        <Route path="/test-checkout-flow" element={<Shell><TestCheckoutFlow /></Shell>} />
        <Route path="/cgu" element={<Shell><Cgu /></Shell>} />
        <Route path="/mentions-legales" element={<Shell><Cgu /></Shell>} />
        <Route path="/cgv" element={<Shell><Cgv /></Shell>} />
        <Route path="/reclamation" element={<Shell><Reclamation /></Shell>} />
        <Route path="/newsletter" element={<Shell><Newsletter /></Shell>} />
        <Route path="/login" element={user ? <Navigate to={safeNextPath(location.search) || (user.role === 'admin' ? '/admin' : '/mon-espace')} replace /> : <Shell><Login /></Shell>} />
        <Route path="/reset-password" element={<Shell><ResetPassword /></Shell>} />
        <Route path="/verifier-email" element={<Shell><VerifyEmail /></Shell>} />
        <Route path="/mot-de-passe-oublie" element={<Shell><ForgotPassword /></Shell>} />
        <Route path="/reserver" element={<Guard><Shell><Booking /></Shell></Guard>} />
        <Route path="/mon-espace" element={<Guard><Shell><MemberDashboard /></Shell></Guard>} />
        <Route path="/mon-abonnement" element={<Guard><Shell><MemberSubscription /></Shell></Guard>} />
        <Route path="/mon-planning" element={<Guard><Shell><MemberPlanning /></Shell></Guard>} />
        <Route path="/mes-paiements" element={<Guard><Shell><MemberPayments /></Shell></Guard>} />
        <Route path="/mon-compte" element={<Guard><Shell><AccountSettings /></Shell></Guard>} />
        <Route path="/admin" element={<Guard admin><AdminLayout /></Guard>}>
          <Route index element={<AdminView desktop={<AdminDashboard />} mobile={<MobileDashboard />} />} />
          <Route path="planning" element={<AdminView desktop={<AdminPlanning />} mobile={<MobilePlanning />} />} />
          <Route path="historique" element={<AdminView desktop={<AdminHistory />} mobile={<MobileHistory />} />} />
          <Route path="espaces" element={<AdminView desktop={<AdminSpaces />} mobile={<MobileSpaces />} />} />
          <Route path="membres" element={<AdminView desktop={<AdminMembers />} mobile={<MobileClients initialSegment="members" />} />} />
          <Route path="membres/:id" element={<AdminView desktop={<AdminMemberDetail />} mobile={<MobileMemberDetail />} />} />
          <Route path="prospects" element={<AdminView desktop={<AdminProspects />} mobile={<MobileClients initialSegment="prospects" />} />} />
          <Route path="codes-promo" element={<AdminView desktop={<AdminPromos />} mobile={<MobilePromos />} />} />
          <Route path="emails" element={<AdminView desktop={<AdminEmails />} mobile={<MobileEmails />} />} />
          <Route path="facturation" element={<AdminQonto />} />
          <Route path="photos" element={<AdminView desktop={<AdminPhotos />} mobile={<MobilePhotos />} />} />
          <Route path="outils" element={<AdminView desktop={<Navigate to="/admin" replace />} mobile={<MobileTools />} />} />
          <Route path="corbeille" element={<AdminTrash />} />
          <Route path="maj" element={<AdminUpdate />} />
        </Route>
        <Route path="*" element={<Shell><NotFound /></Shell>} />
      </Routes>
      {!isLanding && !isAdminRoute && <SiteFooter />}
      {user && user.profile_completed === false && !['/cgu', '/cgv'].includes(location.pathname) && <CompleteProfileModal />}
      <CookieBanner />
      <HelpBubble />
    </ToastProvider>
  );
}
