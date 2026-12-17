import { useEffect, useRef, useState } from 'react';
import { api, msg } from '../api.js';
import ActionButton from './ActionButton.jsx';
import { IconCreditCard, IconShield, IconX } from './Icons.jsx';

let stripeScriptPromise = null;

function loadStripeJs() {
  if (window.Stripe) return Promise.resolve(window.Stripe);
  if (stripeScriptPromise) return stripeScriptPromise;
  stripeScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://js.stripe.com/v3/"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(window.Stripe));
      existing.addEventListener('error', () => reject(new Error('Impossible de charger Stripe.js')));
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://js.stripe.com/v3/';
    s.async = true;
    s.onload = () => resolve(window.Stripe);
    s.onerror = () => reject(new Error('Impossible de charger Stripe.js'));
    document.head.appendChild(s);
  });
  return stripeScriptPromise;
}

/**
 * Modale interne de mise à jour de la carte bancaire via Stripe Elements
 * (SetupIntent). Les coordonnées bancaires sont saisies directement dans
 * l'iframe sécurisée Stripe sans redirection hors de la plateforme.
 */
export default function PaymentMethodModal({ onClose, onSaved }) {
  const mountRef = useRef(null);
  const stripeRef = useRef(null);
  const elementsRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    let paymentEl = null;

    async function init() {
      setLoading(true);
      setError('');
      try {
        const [{ client_secret, publishable_key }, StripeCtor] = await Promise.all([
          api.post('/subscriptions/setup-intent'),
          loadStripeJs(),
        ]);
        if (cancelled) return;
        if (!StripeCtor || !publishable_key || !client_secret) {
          throw new Error('Initialisation Stripe incomplète.');
        }
        const stripe = StripeCtor(publishable_key, { locale: 'fr' });
        const elements = stripe.elements({
          clientSecret: client_secret,
          locale: 'fr',
          appearance: { theme: 'stripe' },
        });
        paymentEl = elements.create('payment', { layout: 'tabs' });
        paymentEl.on('ready', () => {
          if (!cancelled) setReady(true);
        });
        if (mountRef.current) {
          paymentEl.mount(mountRef.current);
        }
        stripeRef.current = stripe;
        elementsRef.current = elements;
      } catch (err) {
        if (!cancelled) {
          setError(err.serverMessage || msg(err.code) || err.message || 'Impossible d’ouvrir le formulaire de carte.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    init();
    return () => {
      cancelled = true;
      try { paymentEl?.destroy(); } catch { /* ignore */ }
    };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!stripeRef.current || !elementsRef.current || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await stripeRef.current.confirmSetup({
        elements: elementsRef.current,
        confirmParams: {
          return_url: `${window.location.origin}/mon-abonnement`,
        },
        redirect: 'if_required',
      });
      if (result.error) {
        setError(result.error.message || 'La validation de la carte a échoué.');
        setSaving(false);
        return;
      }
      const pmId = typeof result.setupIntent?.payment_method === 'string'
        ? result.setupIntent.payment_method
        : result.setupIntent?.payment_method?.id;
      if (!pmId) {
        setError('Aucun moyen de paiement retourné par Stripe.');
        setSaving(false);
        return;
      }
      const saved = await api.post('/subscriptions/payment-method', { payment_method_id: pmId });
      onSaved(saved.payment_method);
    } catch (err) {
      setError(err.serverMessage || msg(err.code) || err.message || 'Erreur lors de l’enregistrement.');
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={() => !saving && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ width: 'min(500px, 100%)' }}>
        <div className="flex-between" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <IconCreditCard size={20} />
            <span>Mettre à jour ma carte</span>
          </h2>
          <button
            type="button"
            className="ghost"
            style={{ color: 'var(--ink)', border: '1px solid var(--line)', padding: '6px 8px' }}
            disabled={saving}
            onClick={onClose}
            aria-label="Fermer"
          >
            <IconX size={16} />
          </button>
        </div>

        <p className="muted" style={{ fontSize: 13, margin: '0 0 14px' }}>
          Cette carte sera utilisée pour vos prochains prélèvements d’abonnement.
        </p>

        {error && <div className="alert error" style={{ marginBottom: 14 }}>{error}</div>}

        <form onSubmit={handleSubmit}>
          {loading && <p className="muted" style={{ margin: '12px 0' }}>Chargement du formulaire sécurisé…</p>}
          <div ref={mountRef} style={{ minHeight: loading ? 0 : 140, marginBottom: 14 }} />

          <div className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 16 }}>
            <IconShield size={14} />
            <span>Paiement sécurisé et chiffré par Stripe. Vos numéros ne transitent jamais par nos serveurs.</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="outline" disabled={saving} onClick={onClose}>
              Annuler
            </button>
            <ActionButton
              type="submit"
              disabled={loading || !ready || saving || Boolean(error && !stripeRef.current)}
              loadingLabel="Enregistrement…"
              successLabel="Carte enregistrée"
            >
              Enregistrer cette carte
            </ActionButton>
          </div>
        </form>
      </div>
    </div>
  );
}
