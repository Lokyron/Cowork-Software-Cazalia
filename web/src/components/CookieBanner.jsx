import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  COOKIE_OPEN_EVENT,
  getCookieConsent,
  initAnalytics,
  setCookieConsent,
} from '../lib/analytics.js';

/**
 * Bandeau de consentement cookies conforme CNIL (opt-in préalable,
 * boutons « Tout refuser » et « Tout accepter » de même niveau).
 */
export default function CookieBanner() {
  const location = useLocation();
  const [open, setOpen] = useState(() => getCookieConsent() === null);

  useEffect(() => {
    if (getCookieConsent() === 'accepted') {
      initAnalytics();
    }
  }, []);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(COOKIE_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(COOKIE_OPEN_EVENT, onOpen);
  }, []);

  if (!open || location.pathname.startsWith('/admin')) return null;

  const choose = (choice) => {
    setCookieConsent(choice);
    setOpen(false);
  };

  return (
    <div
      role="dialog"
      aria-label="Gestion des cookies"
      style={{
        position: 'fixed',
        left: 16,
        right: 16,
        bottom: 16,
        zIndex: 90,
        maxWidth: 680,
        margin: '0 auto',
        background: 'var(--glass-strong, #ffffff)',
        backdropFilter: 'blur(14px)',
        border: '1px solid var(--glass-border, rgba(28,49,85,0.14))',
        boxShadow: '0 10px 30px rgba(24, 33, 53, 0.14)',
        borderRadius: 14,
        padding: '16px 20px',
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 6 }}>Cookies &amp; mesure d’audience</div>
      <p className="muted" style={{ margin: '0 0 14px', fontSize: 13.5, lineHeight: 1.55 }}>
        Cazalia utilise des cookies techniques indispensables au fonctionnement du site et, avec votre accord,
        Google Analytics (via Google Tag Manager) pour mesurer l’audience et améliorer nos services.{' '}
        <Link to="/cgu#cookies">En savoir plus</Link>
      </p>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button type="button" className="outline small" onClick={() => choose('refused')}>
          Tout refuser
        </button>
        <button type="button" className="small" onClick={() => choose('accepted')}>
          Tout accepter
        </button>
      </div>
    </div>
  );
}
