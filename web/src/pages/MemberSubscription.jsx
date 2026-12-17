import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, msg } from '../api.js';
import { useAuth } from '../auth.jsx';
import ActionButton from '../components/ActionButton.jsx';
import {
  IconCalendar, IconCreditCard, IconDownload, IconExternalLink,
} from '../components/Icons.jsx';
import PaymentMethodModal from '../components/PaymentMethodModal.jsx';
import ReservationNotice from '../components/ReservationNotice.jsx';
import { useToast } from '../components/Toast.jsx';
import { fmtDate } from '../time.js';
import { CONFIDENTIELLE, bureauForfaitsLabel, eurc } from '../vitrine-tarifs.js';

const TIER_RANK = { ESSENTIEL: 1, CONFORT: 2, PREMIUM: 3 };
const TIER_NAMES = { ESSENTIEL: 'Essentiel', CONFORT: 'Confort', PREMIUM: 'Premium' };
const CARD_BRANDS = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  amex: 'American Express',
  cartes_bancaires: 'Carte Bancaire',
};

const DEFAULTS = {
  open_space: { demi_journee: 1200, journee: 2000 },
  meeting_room: { heure: 2000, demi_journee: 3500, journee: 5000 },
  subscriptions: { ESSENTIEL: 16000, CONFORT: 22000, PREMIUM: 30000 },
  confort_meeting_discount: 0.5,
  essentiel_quota_days: 12,
  private_office: null,
};

const periodFmt = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris', day: '2-digit', month: 'long', year: 'numeric',
});
const eur = (c) => ((Number(c) || 0) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

function plansFrom(t) {
  const bureau = bureauForfaitsLabel(t.private_office) ? [['Bureau privatif', 'Non inclus, au tarif ponctuel']] : [];
  return [
    {
      tier: 'ESSENTIEL',
      name: 'Essentiel',
      price: t.subscriptions.ESSENTIEL,
      features: [
        ['Open Space', `${t.essentiel_quota_days} jours / mois inclus`],
        ['Salle de réunion', 'Tarif standard'],
        ['Salle confidentielle', CONFIDENTIELLE],
        ...bureau,
      ],
    },
    {
      tier: 'CONFORT',
      name: 'Confort',
      price: t.subscriptions.CONFORT,
      popular: true,
      features: [
        ['Open Space', 'Illimité'],
        ['Salle de réunion', `−${Math.round((1 - t.confort_meeting_discount) * 100)} % sur chaque réservation`],
        ['Salle confidentielle', CONFIDENTIELLE],
        ...bureau,
      ],
    },
    {
      tier: 'PREMIUM',
      name: 'Premium',
      price: t.subscriptions.PREMIUM,
      features: [
        ['Open Space', 'Illimité'],
        ['Salle de réunion', 'Illimitée incluse'],
        ['Salle confidentielle', CONFIDENTIELLE],
        ...bureau,
      ],
    },
  ];
}

function previewAmountCents(preview) {
  if (!preview) return null;
  if (preview.amount_due_cents != null) return preview.amount_due_cents;
  if (preview.difference_cents != null) return preview.difference_cents;
  if (preview.proration_cents != null) return preview.proration_cents;
  if (preview.amount_cents != null) return preview.amount_cents;
  if (preview.amount_due != null) return preview.amount_due;
  return null;
}

function InvoiceStatusBadge({ status }) {
  if (status === 'paid') return <span className="badge green">Payée</span>;
  if (status === 'open') return <span className="badge red">À régler</span>;
  if (status === 'void') return <span className="badge grey">Annulée</span>;
  if (status === 'uncollectible') return <span className="badge red">Impayée</span>;
  return <span className="badge grey">{status}</span>;
}

export default function MemberSubscription() {
  const { refresh } = useAuth();
  const { toast } = useToast();

  const [sub, setSub] = useState(null);
  const [tarifs, setTarifs] = useState(DEFAULTS);
  const [paymentMethod, setPaymentMethod] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [billingLoading, setBillingLoading] = useState(false);

  const [confirmCancel, setConfirmCancel] = useState(false);
  const [subBusy, setSubBusy] = useState(false);
  const [busyTier, setBusyTier] = useState(null);
  const [cancelingPending, setCancelingPending] = useState(false);
  const [changeModal, setChangeModal] = useState(null);
  const [subscribeModal, setSubscribeModal] = useState(null);
  const [cgvAccepted, setCgvAccepted] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [cardModalOpen, setCardModalOpen] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [subRes, pricingRes] = await Promise.all([
        api.get('/subscriptions/me'),
        api.get('/pricing').catch(() => null),
      ]);
      setSub(subRes);
      if (pricingRes) setTarifs({ ...DEFAULTS, ...pricingRes });
    } finally {
      setLoading(false);
    }

    setBillingLoading(true);
    try {
      const [pmRes, invRes] = await Promise.all([
        api.get('/subscriptions/payment-method').catch(() => ({ payment_method: null })),
        api.get('/subscriptions/invoices').catch(() => ({ invoices: [] })),
      ]);
      setPaymentMethod(pmRes?.payment_method || null);
      setInvoices(invRes?.invoices || []);
    } finally {
      setBillingLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll().catch(() => setLoading(false));
  }, [loadAll]);

  const setSubCancellation = async (cancel) => {
    setSubBusy(true);
    try {
      await api.post(cancel ? '/subscriptions/cancel' : '/subscriptions/resume');
      await Promise.all([loadAll(), refresh()]);
      setConfirmCancel(false);
      toast.ok(
        cancel ? 'Résiliation enregistrée' : 'Abonnement repris',
        cancel
          ? 'Votre accès reste actif jusqu’au terme de la période en cours.'
          : 'Il se renouvellera normalement.',
      );
    } catch (err) {
      toast.error('Erreur', err.serverMessage || msg(err.code));
    } finally {
      setSubBusy(false);
    }
  };

  const openChangeModal = async (plan) => {
    const isUpgrade = TIER_RANK[plan.tier] > TIER_RANK[currentTier];
    if (isUpgrade) {
      setBusyTier(plan.tier);
      try {
        const preview = await api.get(`/subscriptions/preview-change?tier=${encodeURIComponent(plan.tier)}`);
        setChangeModal({ mode: 'upgrade', plan, preview });
      } catch (err) {
        toast.error('Erreur', err.serverMessage || msg(err.code));
      } finally {
        setBusyTier(null);
      }
      return;
    }
    setChangeModal({ mode: 'downgrade', plan, preview: null });
  };

  const confirmPlanChange = async () => {
    if (!changeModal) return;
    setConfirmBusy(true);
    try {
      const res = await api.post('/subscriptions/change', { tier: changeModal.plan.tier });
      if (res?.payment_url) {
        window.location.assign(res.payment_url);
        return;
      }
      const targetName = changeModal.plan.name;
      const mode = changeModal.mode;
      setChangeModal(null);
      await Promise.all([loadAll(), refresh()]);
      if (mode === 'upgrade') {
        toast.celebrate(`Formule ${targetName} activée !`, `Votre abonnement est désormais passé à la formule ${targetName}.`);
      } else {
        toast.ok(`Passage vers ${targetName} programmé`, 'Changement effectif à la prochaine facturation.');
      }
    } catch (err) {
      toast.error('Erreur', err.serverMessage || msg(err.code));
    } finally {
      setConfirmBusy(false);
    }
  };

  const cancelPendingChange = async () => {
    setCancelingPending(true);
    try {
      await api.del('/subscriptions/pending-change');
      await Promise.all([loadAll(), refresh()]);
      toast.ok('Changement annulé', 'Le changement de formule programmé a été annulé.');
    } catch (err) {
      toast.error('Erreur', err.serverMessage || msg(err.code));
    } finally {
      setCancelingPending(false);
    }
  };

  const confirmSubscribe = async () => {
    if (!subscribeModal || !cgvAccepted) return;
    const { tier } = subscribeModal.plan;
    setBusyTier(tier);
    setConfirmBusy(true);
    try {
      const { url } = await api.post('/subscriptions/checkout', { tier });
      if (url) {
        window.location.assign(url);
        return;
      }
    } catch (err) {
      toast.error('Erreur', err.serverMessage || msg(err.code));
      setBusyTier(null);
      setConfirmBusy(false);
      setSubscribeModal(null);
    }
  };

  if (loading) return <p className="muted">Chargement…</p>;

  const hasActiveSub = Boolean(sub && (sub.status === 'active' || sub.status === 'past_due') && sub.tier !== 'NONE');
  const currentTier = hasActiveSub ? sub.tier : null;
  const isGifted = hasActiveSub && sub.source === 'admin';
  const pendingTier = hasActiveSub ? sub.pending_tier : null;
  const plans = plansFrom(tarifs);
  const pct = sub ? Math.min(100, Math.round((sub.quota_used / sub.quota_total) * 100)) : 0;

  return (
    <div>
      <div className="flex-between" style={{ marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1>Mon abonnement</h1>
          <p className="subtitle" style={{ margin: 0 }}>
            Gérez votre formule, votre moyen de paiement et vos factures sans quitter votre espace.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link to="/tarifs"><button className="outline small">Voir les tarifs ponctuels</button></Link>
          <Link to="/mon-espace"><button className="outline small">← Mon espace</button></Link>
        </div>
      </div>

      {/* ── ÉTAT ACTUEL DE L'ABONNEMENT ───────────────────────────────────── */}
      {hasActiveSub ? (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="flex-between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div>
              <div className="hero-tag" style={{ marginBottom: 6 }}>Formule active</div>
              <h2 style={{ margin: '0 0 4px' }}>
                Formule {TIER_NAMES[sub.tier] || sub.tier}
                {isGifted && <span className="badge green" style={{ marginLeft: 8 }}>Offert</span>}
                {sub.status === 'past_due' && <span className="badge red" style={{ marginLeft: 8 }}>Paiement en attente</span>}
              </h2>
              {isGifted ? (
                <div className="muted seats">
                  {sub.current_period_end
                    ? `Votre abonnement offert arrive à échéance le ${periodFmt.format(new Date(sub.current_period_end))}.`
                    : 'Abonnement offert sans limite de durée.'}
                </div>
              ) : sub.current_period_end && (
                <div className="muted seats">
                  Période en cours jusqu’au {periodFmt.format(new Date(sub.current_period_end))}
                </div>
              )}
            </div>
          </div>

          {sub.tier === 'ESSENTIEL' && (
            <div style={{ marginTop: 14 }}>
              <div className="flex-between seats" style={{ marginBottom: 6 }}>
                <span>Jours Open Space utilisés ce mois-ci</span>
                <strong>{Number(sub.quota_used).toLocaleString('fr-FR')} / {sub.quota_total}</strong>
              </div>
              <div className="quota-bar"><div className="quota-fill" style={{ width: `${pct}%` }} /></div>
              <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
                Au-delà de {sub.quota_total} jours, les réservations Open Space passent au tarif ponctuel
                ({eur(tarifs.open_space.demi_journee)} la demi-journée, {eur(tarifs.open_space.journee)} la journée).
              </p>
            </div>
          )}

          {(sub.tier === 'CONFORT' || sub.tier === 'PREMIUM') && (
            <p className="muted" style={{ fontSize: 13, margin: '12px 0 0' }}>
              ✓ Open Space illimité inclus
              {sub.tier === 'PREMIUM'
                ? ' · Salle de réunion illimitée incluse'
                : ` · −${Math.round((1 - tarifs.confort_meeting_discount) * 100)} % sur la salle de réunion`}.
            </p>
          )}

          <ReservationNotice variant="abonnement" compact style={{ marginTop: 14 }} />

          {pendingTier && (
            <div className="sub-cancel-notice" style={{ marginTop: 14 }}>
              <span>
                Passage vers <strong>{TIER_NAMES[pendingTier] || pendingTier}</strong> prévu le{' '}
                <strong>{sub.current_period_end ? fmtDate(sub.current_period_end) : 'prochaine facturation'}</strong>
                {' '}— vos avantages actuels restent actifs jusque-là.
              </span>
              <ActionButton
                type="button"
                className="outline small"
                disabled={cancelingPending}
                onClick={cancelPendingChange}
                loadingLabel="Annulation…"
                successLabel="Annulé !"
              >
                Annuler le changement
              </ActionButton>
            </div>
          )}

          {!isGifted && (sub.cancel_at_period_end ? (
            <div className="sub-cancel-notice" style={{ marginTop: 14 }}>
              <div>
                <strong>Résiliation programmée.</strong>{' '}
                Votre accès reste actif jusqu’au{' '}
                {sub.current_period_end ? periodFmt.format(new Date(sub.current_period_end)) : 'terme de la période en cours'}.
                Aucun prélèvement ne sera effectué ensuite.
              </div>
              <ActionButton
                className="outline small"
                onClick={() => setSubCancellation(false)}
                disabled={subBusy}
                loadingLabel="Reprise…"
                successLabel="Repris !"
              >
                Reprendre mon abonnement
              </ActionButton>
            </div>
          ) : confirmCancel ? (
            <div className="alert error" style={{ marginTop: 14 }}>
              <strong>Résilier la formule {TIER_NAMES[sub.tier] || sub.tier} ?</strong>
              <p style={{ margin: '6px 0 10px' }}>
                Votre accès et votre quota restent actifs jusqu’au{' '}
                {sub.current_period_end ? periodFmt.format(new Date(sub.current_period_end)) : 'terme de la période en cours'}.
                La période déjà réglée n’est pas remboursée, même partiellement. Vous pourrez revenir
                sur cette décision jusqu’à cette date.
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <ActionButton
                  className="danger small"
                  onClick={() => setSubCancellation(true)}
                  disabled={subBusy}
                  loadingLabel="Résiliation…"
                  successLabel="Résilié"
                >
                  Confirmer la résiliation
                </ActionButton>
                <button className="outline small" onClick={() => setConfirmCancel(false)} disabled={subBusy}>
                  Garder mon abonnement
                </button>
              </div>
            </div>
          ) : (
            <button
              className="ghost small"
              style={{ marginTop: 14, padding: 0 }}
              onClick={() => setConfirmCancel(true)}
            >
              Résilier mon abonnement
            </button>
          ))}
        </div>
      ) : (
        <div className="card" style={{ marginBottom: 20 }}>
          <h2 style={{ margin: '0 0 4px' }}>Aucun abonnement actif</h2>
          <p className="muted" style={{ margin: 0 }}>
            Choisissez une formule mensuelle ci-dessous sans engagement de durée, ou continuez à réserver à la carte.
          </p>
        </div>
      )}

      {/* ── MOYEN DE PAIEMENT (ABONNEMENTS STRIPE) ────────────────────────── */}
      {hasActiveSub && !isGifted && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="flex-between" style={{ flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h2 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconCreditCard size={18} />
                <span>Moyen de paiement</span>
              </h2>
              {billingLoading ? (
                <p className="muted" style={{ margin: 0, fontSize: 14 }}>Chargement…</p>
              ) : paymentMethod ? (
                <p style={{ margin: 0, fontSize: 14 }}>
                  <strong>{CARD_BRANDS[paymentMethod.brand] || paymentMethod.brand}</strong>{' '}
                  •••• {paymentMethod.last4}{' '}
                  <span className="muted">
                    · Expire {String(paymentMethod.exp_month).padStart(2, '0')}/{paymentMethod.exp_year}
                  </span>
                </p>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                  Aucune carte enregistrée par défaut.
                </p>
              )}
            </div>
            <button type="button" className="outline" onClick={() => setCardModalOpen(true)}>
              {paymentMethod ? 'Modifier ma carte' : 'Ajouter une carte'}
            </button>
          </div>
        </div>
      )}

      {/* ── FORMULES / CHANGEMENT DE FORMULE ──────────────────────────────── */}
      <div className="card" style={{ marginBottom: 20 }}>
        <h2 style={{ margin: '0 0 4px' }}>
          {hasActiveSub ? 'Changer de formule' : 'Choisir une formule'}
        </h2>
        <p className="muted" style={{ margin: '0 0 16px', fontSize: 14 }}>
          {isGifted
            ? 'Vous bénéficiez d’un abonnement offert géré par l’administration. Le changement de formule en ligne est désactivé.'
            : hasActiveSub
              ? 'Passez à une formule supérieure immédiatement au prorata, ou programmez un passage à une formule inférieure pour la prochaine échéance.'
              : 'Abonnement mensuel sans engagement, résiliable à tout moment depuis cette page.'}
        </p>

        <div className="plan-grid" style={{ marginTop: 0 }}>
          {plans.map((p) => {
            const isCurrent = hasActiveSub && p.tier === currentTier;
            const isUpgrade = hasActiveSub && TIER_RANK[p.tier] > TIER_RANK[currentTier];
            const isDowngrade = hasActiveSub && TIER_RANK[p.tier] < TIER_RANK[currentTier];
            const isPendingTarget = hasActiveSub && pendingTier === p.tier;
            const cardClass = `card plan-card ${isCurrent ? 'current' : p.popular ? 'popular' : ''}`;

            return (
              <div key={p.tier} className={cardClass}>
                {isCurrent ? (
                  <div className="plan-badge current">
                    Votre formule actuelle{isGifted ? ' · Offert' : ''}
                  </div>
                ) : (
                  p.popular && <div className="plan-badge">Le plus populaire</div>
                )}
                <h3 className="plan-name">{p.name}</h3>
                <div className="plan-price">
                  <strong>{eurc(p.price)}</strong><span className="muted"> / mois</span>
                </div>
                <ul className="plan-features">
                  {p.features.map(([k, v]) => (
                    <li key={k}><span className="plan-check">✓</span> <span><strong>{k} :</strong> {v}</span></li>
                  ))}
                </ul>
                <p className="muted" style={{ fontSize: 12, margin: '0 0 12px', display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                  <IconCalendar size={14} style={{ marginTop: 2, flexShrink: 0 }} />
                  <span>Réservation du créneau à faire sur votre espace avant chaque venue.</span>
                </p>

                {isCurrent ? (
                  <button className="outline" style={{ width: '100%', marginTop: 'auto' }} disabled>
                    Formule actuelle
                  </button>
                ) : hasActiveSub ? (
                  <button
                    className={isUpgrade && !isGifted ? '' : 'outline'}
                    style={{ width: '100%', marginTop: 'auto' }}
                    disabled={isGifted || isPendingTarget || busyTier === p.tier}
                    onClick={() => openChangeModal(p)}
                  >
                    {busyTier === p.tier
                      ? '…'
                      : isPendingTarget
                        ? 'Changement programmé'
                        : isUpgrade
                          ? 'Upgrader'
                          : isDowngrade
                            ? 'Downgrader'
                            : 'Changer'}
                  </button>
                ) : (
                  <button
                    className={p.popular ? '' : 'outline'}
                    style={{ width: '100%', marginTop: 'auto' }}
                    disabled={busyTier === p.tier}
                    onClick={() => { setCgvAccepted(false); setSubscribeModal({ plan: p }); }}
                  >
                    {busyTier === p.tier ? 'Redirection…' : `Choisir ${p.name}`}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── FACTURES D'ABONNEMENT ─────────────────────────────────────────── */}
      {((hasActiveSub && !isGifted) || invoices.length > 0) && (
        <div className="card">
          <h2 style={{ margin: '0 0 12px' }}>Factures d’abonnement</h2>
          {billingLoading ? (
            <p className="muted">Chargement des factures…</p>
          ) : invoices.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>Aucune facture d’abonnement pour le moment.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Numéro</th>
                    <th>Statut</th>
                    <th style={{ textAlign: 'right' }}>Montant</th>
                    <th style={{ textAlign: 'right' }}>Justificatif</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td>{inv.created ? fmtDate(inv.created) : '-'}</td>
                      <td style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13 }}>{inv.number || inv.id}</td>
                      <td><InvoiceStatusBadge status={inv.status} /></td>
                      <td style={{ textAlign: 'right' }}>{eur(inv.status === 'paid' ? inv.amount_paid_cents : inv.total_cents)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
                          {inv.invoice_pdf && (
                            <a href={inv.invoice_pdf} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <IconDownload size={14} />
                              <span>PDF</span>
                            </a>
                          )}
                          {inv.hosted_invoice_url && (
                            <a href={inv.hosted_invoice_url} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <IconExternalLink size={14} />
                              <span>Détail</span>
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── MODALE CHANGEMENT DE FORMULE ──────────────────────────────────── */}
      {changeModal && (
        <div className="modal-overlay" onClick={() => !confirmBusy && setChangeModal(null)}>
          <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ margin: '0 0 8px' }}>
              {changeModal.mode === 'upgrade'
                ? `Passer à la formule ${changeModal.plan.name}`
                : `Downgrader vers ${changeModal.plan.name}`}
            </h2>
            {changeModal.mode === 'upgrade' ? (
              <div style={{ display: 'grid', gap: 10, fontSize: 14, margin: '12px 0 18px' }}>
                <p style={{ margin: 0 }}>
                  Votre formule passe immédiatement de <strong>{TIER_NAMES[currentTier] || currentTier}</strong> à{' '}
                  <strong>{changeModal.plan.name}</strong> ({eurc(changeModal.plan.price)} / mois).
                </p>
                <div className="card" style={{ padding: '12px 14px' }}>
                  <div className="muted" style={{ fontSize: 12 }}>Différence à régler aujourd’hui</div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--navy)' }}>
                    {previewAmountCents(changeModal.preview) != null
                      ? eurc(previewAmountCents(changeModal.preview))
                      : 'Calculée au paiement'}
                  </div>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  Ce montant est facturé dès confirmation sur le moyen de paiement enregistré pour votre abonnement actuel.
                </p>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 10, fontSize: 14, margin: '12px 0 18px' }}>
                <p style={{ margin: 0 }}>
                  <strong>Aucun paiement aujourd’hui</strong> : aucun montant ne sera prélevé ni remboursé immédiatement.
                </p>
                <p className="muted" style={{ margin: 0 }}>
                  Vous conservez tous les avantages de votre formule actuelle (<strong>{TIER_NAMES[currentTier] || currentTier}</strong>) jusqu’à votre prochaine facturation
                  {sub?.current_period_end ? <> le <strong>{fmtDate(sub.current_period_end)}</strong></> : ''}.
                </p>
                <p className="muted" style={{ margin: 0 }}>
                  La formule <strong>{changeModal.plan.name}</strong> ({eurc(changeModal.plan.price)} / mois) prendra effet automatiquement à cette date.
                </p>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="outline" disabled={confirmBusy} onClick={() => setChangeModal(null)}>
                Annuler
              </button>
              <ActionButton
                type="button"
                disabled={confirmBusy}
                onClick={confirmPlanChange}
                celebrate={changeModal.mode === 'upgrade'}
                loadingLabel="Validation…"
                successLabel="Confirmé !"
              >
                {changeModal.mode === 'upgrade' ? 'Confirmer l’upgrade' : 'Confirmer le downgrade'}
              </ActionButton>
            </div>
          </div>
        </div>
      )}

      {/* ── MODALE SOUSCRIPTION ───────────────────────────────────────────── */}
      {subscribeModal && (
        <div className="modal-overlay" onClick={() => !confirmBusy && setSubscribeModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(480px, 100%)' }}>
            <div className="flex-between" style={{ marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>Souscrire à {subscribeModal.plan.name}</h2>
              <button
                type="button"
                className="ghost"
                style={{ color: 'var(--ink)', border: '1px solid var(--line)' }}
                disabled={confirmBusy}
                onClick={() => setSubscribeModal(null)}
              >
                ✕
              </button>
            </div>
            <p style={{ margin: '8px 0', fontSize: 14 }}>
              Abonnement mensuel à <strong>{eurc(subscribeModal.plan.price)} / mois</strong>, sans
              engagement de durée et résiliable à tout moment depuis cette page.
            </p>
            <label className="consent" style={{ margin: '14px 0 18px' }}>
              <input
                type="checkbox"
                checked={cgvAccepted}
                onChange={(e) => setCgvAccepted(e.target.checked)}
              />
              <span>
                J’accepte les <Link to="/cgv" target="_blank">conditions générales de vente</Link>{' '}
                (prélèvement mensuel reconduit tacitement jusqu’à résiliation).
              </span>
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="outline" disabled={confirmBusy} onClick={() => setSubscribeModal(null)}>
                Annuler
              </button>
              <ActionButton
                type="button"
                disabled={confirmBusy || !cgvAccepted}
                onClick={confirmSubscribe}
                loadingLabel="Redirection…"
                successLabel="Redirection…"
              >
                Continuer vers le paiement
              </ActionButton>
            </div>
          </div>
        </div>
      )}

      {/* ── MODALE MISE À JOUR CARTE BANCAIRE (STRIPE ELEMENTS) ───────────── */}
      {cardModalOpen && (
        <PaymentMethodModal
          onClose={() => setCardModalOpen(false)}
          onSaved={(pm) => {
            setPaymentMethod(pm);
            setCardModalOpen(false);
            toast.ok('Carte enregistrée', 'Votre moyen de paiement par défaut a été mis à jour.');
          }}
        />
      )}
    </div>
  );
}
