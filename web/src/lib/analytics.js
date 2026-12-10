const GTM_ID = 'GTM-P34G5PSF';
const CONSENT_KEY = 'cazalia_cookie_consent';
const OPEN_EVENT = 'cazalia:open-cookie-banner';

let loaded = false;

/**
 * Lit le choix de consentement aux cookies d'audience ('accepted' | 'refused' | null).
 * @returns {'accepted' | 'refused' | null}
 */
export function getCookieConsent() {
  try {
    const val = localStorage.getItem(CONSENT_KEY);
    return val === 'accepted' || val === 'refused' ? val : null;
  } catch {
    return null;
  }
}

/**
 * Enregistre le choix de consentement et charge GTM/Analytics si accepté.
 * @param {'accepted' | 'refused'} choice
 */
export function setCookieConsent(choice) {
  try {
    localStorage.setItem(CONSENT_KEY, choice);
  } catch {
    /* ignore */
  }
  if (choice === 'accepted') {
    initAnalytics();
    trackPageView(window.location.pathname + window.location.search);
  } else if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
    window.gtag('consent', 'update', { analytics_storage: 'denied' });
  }
}

/**
 * Ouvre le bandeau de préférences cookies (depuis le pied de page ou les CGU).
 */
export function openCookieBanner() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_EVENT));
  }
}

export const COOKIE_OPEN_EVENT = OPEN_EVENT;

/**
 * Initialise Google Tag Manager / gtag uniquement si l'utilisateur a consenti.
 */
export function initAnalytics() {
  if (typeof window === 'undefined' || loaded) return;
  if (getCookieConsent() !== 'accepted') return;
  loaded = true;

  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }
  window.gtag = window.gtag || gtag;

  window.gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  window.gtag('js', new Date());
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });

  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtm.js?id=${GTM_ID}`;
  document.head.appendChild(script);
}

/**
 * Remonte un changement de page dans la SPA React (uniquement si consenti).
 * @param {string} path
 */
export function trackPageView(path) {
  if (typeof window === 'undefined' || getCookieConsent() !== 'accepted') return;
  if (!loaded) initAnalytics();
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event: 'page_view', page_path: path });
  if (typeof window.gtag === 'function') {
    window.gtag('event', 'page_view', { page_path: path });
  }
}
