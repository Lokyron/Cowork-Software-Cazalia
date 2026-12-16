import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import { useAuth } from '../auth.jsx';
import ContactModal from '../components/ContactModal.jsx';
import { IconCalendar } from '../components/Icons.jsx';
import PublicHeader from '../components/PublicHeader.jsx';
import ReservationNotice from '../components/ReservationNotice.jsx';
import { fmtDate } from '../time.js';
import { CONFIDENTIELLE, bureauForfaitsLabel, eurc, privateOfficeCard, samediNote } from '../vitrine-tarifs.js';
import { useToast } from '../components/Toast.jsx';
import ActionButton from '../components/ActionButton.jsx';

// Les montants viennent de GET /api/pricing, c'est-à-dire de la source de vérité
// du moteur de facturation (config.pricing). Ces valeurs ne servent que de repli
// si l'appel échoue : la page affiche alors la grille connue plutôt que du vide.
const DEFAULTS = {
  open_space: { demi_journee: 1200, journee: 2000 },
  meeting_room: { heure: 2000, demi_journee: 3500, journee: 5000 },
  subscriptions: { ESSENTIEL: 16000, CONFORT: 22000, PREMIUM: 30000 },
  confort_meeting_discount: 0.5,
  essentiel_quota_days: 12,
  samedi: { demi_journee: true, journee: false },
  // Pas de repli pour le bureau privatif : sans réponse de l'API, on ne sait pas
  // s'il est réservable, donc la carte n'est pas affichée.
  private_office: null,
};

// Formules d'abonnement. Le montant réellement prélevé vient des Prices Stripe
// configurés dans l'administration ; celui affiché ici est indicatif.
// Le bureau privatif n'est inclus dans aucune formule (cf. lib/pricing.js serveur) :
// quand il est réservable en ligne, chaque carte le dit.
const plansFrom = (t) => {
  const bureau = bureauForfaitsLabel(t.private_office) ? [['Bureau privatif', 'Non inclus, au tarif ponctuel']] : [];
  return [
  {
    tier: 'ESSENTIEL', name: 'Essentiel', price: t.subscriptions.ESSENTIEL,
    features: [
      ['Open Space', `${t.essentiel_quota_days} jours / mois inclus`],
      ['Salle de réunion', 'Tarif standard'],
      ['Salle confidentielle', CONFIDENTIELLE],
      ...bureau,
    ],
  },
  {
    tier: 'CONFORT', name: 'Confort', price: t.subscriptions.CONFORT, popular: true,
    features: [
      ['Open Space', 'Illimité'],
      ['Salle de réunion', `−${Math.round((1 - t.confort_meeting_discount) * 100)} % sur chaque réservation`],
      ['Salle confidentielle', CONFIDENTIELLE],
      ...bureau,
    ],
  },
  {
    tier: 'PREMIUM', name: 'Premium', price: t.subscriptions.PREMIUM,
    features: [
      ['Open Space', 'Illimité'],
      ['Salle de réunion', 'Illimitée incluse'],
      ['Salle confidentielle', CONFIDENTIELLE],
      ...bureau,
    ],
  },
  ];
};

// Univers du sélecteur segmenté. L'ordre fixe l'ordre d'affichage et la position
// du surligné glissant. « Abonnement » est au centre et affiché par défaut.
const SEGMENTS = [
  { id: 'ponctuel', label: 'Ponctuel' },
  { id: 'abonnement', label: 'Abonnement' },
  { id: 'privatisation', label: 'Privatisation' },
];

const TIER_RANK = { ESSENTIEL: 1, CONFORT: 2, PREMIUM: 3 };
const TIER_NAMES = { ESSENTIEL: 'Essentiel', CONFORT: 'Confort', PREMIUM: 'Premium' };

function previewAmountCents(preview) {
  if (!preview) return null;
  if (preview.amount_due_cents != null) return preview.amount_due_cents;
  if (preview.difference_cents != null) return preview.difference_cents;
  if (preview.proration_cents != null) return preview.proration_cents;
  if (preview.amount_cents != null) return preview.amount_cents;
  if (preview.amount_due != null) return preview.amount_due;
  return null;
}

export default function Pricing() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [devis, setDevis] = useState(false);
  const [busyTier, setBusyTier] = useState(null);
  const [cancelingPending, setCancelingPending] = useState(false);
  const [changeModal, setChangeModal] = useState(null); // { mode: 'upgrade'|'downgrade', plan, preview }
  const [subscribeModal, setSubscribeModal] = useState(null); // { plan }
  const [cgvAccepted, setCgvAccepted] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [tarifs, setTarifs] = useState(DEFAULTS);
  // Univers affiché via le sélecteur segmenté. Vue par défaut : l'abonnement.
  const [tab, setTab] = useState('abonnement');
  const [durationFilter, setDurationFilter] = useState('all');
  const [officeHighlight, setOfficeHighlight] = useState(false);
  const tabIndex = SEGMENTS.findIndex((s) => s.id === tab);

  // Grille tarifaire servie par l'API. En cas d'échec, on garde DEFAULTS.
  useEffect(() => {
    api.get('/pricing').then((r) => setTarifs({ ...DEFAULTS, ...r })).catch(() => {});
  }, []);

  // Retour d'un Checkout d'abonnement annulé.
  useEffect(() => {
    if (searchParams.get('abonnement') === 'cancel') {
      toast.warn('Souscription annulée', "Aucun montant n'a été prélevé.");
      searchParams.delete('abonnement'); setSearchParams(searchParams, { replace: true });
    }
  }, [searchParams, setSearchParams, toast]);

  const hasActiveSub = Boolean(user && (user.subscription_status === 'active' || user.subscription_status === 'past_due'));
  const currentTier = hasActiveSub ? user.subscription_tier : null;
  const isAdminSub = hasActiveSub && user.subscription_source === 'admin';
  const pendingTier = hasActiveSub ? user.subscription_pending_tier : null;

  const subscribe = (plan) => {
    // Non connecté : on mémorise l'intention et on envoie vers la connexion ;
    // l'espace client reprend la souscription à l'arrivée.
    if (!user) {
      try { sessionStorage.setItem('pendingTier', plan.tier); } catch { /* stockage indisponible */ }
      navigate('/login');
      return;
    }
    setCgvAccepted(false);
    setSubscribeModal({ plan });
  };

  const confirmSubscribe = async () => {
    if (!subscribeModal || !cgvAccepted) return;
    const { tier } = subscribeModal.plan;
    setBusyTier(tier);
    setConfirmBusy(true);
    try {
      const { url } = await api.post('/subscriptions/checkout', { tier });
      if (url) { window.location.assign(url); return; }
    } catch (err) {
      toast.error('Erreur', err.serverMessage || msg(err.code));
      setBusyTier(null);
      setConfirmBusy(false);
      setSubscribeModal(null);
      throw err;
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
      await refresh();
      const targetName = changeModal.plan.name;
      const mode = changeModal.mode;
      setChangeModal(null);
      if (mode === 'upgrade') {
        toast.celebrate(`Formule ${targetName} activée !`, `Votre abonnement est désormais passé à la formule ${targetName}.`);
      } else {
        toast.ok(`Passage vers ${targetName} programmé`, 'Changement effectif à la prochaine facturation.');
      }
    } catch (err) {
      toast.error('Erreur', err.serverMessage || msg(err.code));
      throw err;
    } finally {
      setConfirmBusy(false);
    }
  };

  const cancelPendingChange = async () => {
    setCancelingPending(true);
    try {
      await api.del('/subscriptions/pending-change');
      await refresh();
      toast.ok('Changement annulé', 'Le changement de formule programmé a été annulé.');
    } catch (err) {
      toast.error('Erreur', err.serverMessage || msg(err.code));
      throw err;
    } finally {
      setCancelingPending(false);
    }
  };

  const plans = plansFrom(tarifs);
  const officeCard = privateOfficeCard(tarifs.private_office);
  const officeHalfCents = tarifs.private_office?.half_day_cents > 0 ? Number(tarifs.private_office.half_day_cents) : null;
  const officeDayCents = tarifs.private_office?.day_cents > 0 ? Number(tarifs.private_office.day_cents) : null;
  const bureauForfaits = bureauForfaitsLabel(tarifs.private_office);
  const noteSamedi = samediNote(tarifs.samedi);
  const goReserver = () => navigate(user ? '/reserver' : '/login');

  return (
    <>
      <PublicHeader solid />
      <main className="container">
      <div className="pricing-page">
      <div className="section-head" style={{ marginTop: 8 }}>
        <span className="eyebrow dark">Nos formules</span>
        <h1 className="big">Un abonnement, ou à la carte.</h1>
        <p className="lead" style={{ maxWidth: 620, margin: '0 auto' }}>
          Choisissez l'abonnement mensuel qui vous ressemble, ou réservez ponctuellement sans engagement.
        </p>
      </div>

      {/* ── Sélecteur segmenté « slidable » (surligné glissant) ───────────── */}
      <div className="tarif-seg" role="tablist" aria-label="Type d'offre">
        <span className="tarif-seg-hl" style={{ transform: `translateX(${tabIndex * 100}%)` }} aria-hidden="true" />
        {SEGMENTS.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={tab === s.id}
            className={`tarif-seg-btn ${tab === s.id ? 'active' : ''}`}
            onClick={() => setTab(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* ── Abonnement : les 3 cartes ─────────────────────────────────────── */}
      {tab === 'abonnement' && (
      <>
      {pendingTier && (
        <div className="sub-cancel-notice" style={{ maxWidth: 720, margin: '0 auto 18px' }}>
          <span>
            Passage vers <strong>{TIER_NAMES[pendingTier] || pendingTier}</strong> prévu le{' '}
            <strong>{user.current_period_end ? fmtDate(user.current_period_end) : 'prochaine facturation'}</strong>
            {' '}- vos avantages actuels restent actifs jusque-là.
          </span>
          <ActionButton
            type="button"
            className="outline"
            disabled={cancelingPending}
            onClick={cancelPendingChange}
            loadingLabel="Annulation…"
            successLabel="Annulé !"
          >
            Annuler le changement
          </ActionButton>
        </div>
      )}
      {isAdminSub && (
        <div className="alert ok" style={{ maxWidth: 720, margin: '0 auto 18px' }}>
          Vous bénéficiez d'un abonnement offert géré par l'administration. Le changement de formule en ligne est désactivé.
        </div>
      )}
      <div className="plan-grid">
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
                Votre abonnement actuel{isAdminSub ? ' · Offert' : ''}
              </div>
            ) : (
              p.popular && <div className="plan-badge">Le plus populaire</div>
            )}
            <h2 className="plan-name">{p.name}</h2>
            <div className="plan-price"><strong>{eurc(p.price)}</strong><span className="muted"> / mois</span></div>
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
              <button
                className="outline"
                style={{ width: '100%', marginTop: 'auto' }}
                disabled
              >
                Formule actuelle
              </button>
            ) : hasActiveSub ? (
              <>
                <button
                  className={isUpgrade && !isAdminSub ? '' : 'outline'}
                  style={{ width: '100%', marginTop: 'auto' }}
                  disabled={isAdminSub || isPendingTarget || busyTier === p.tier}
                  title={isAdminSub ? 'Abonnement offert géré par l’administration' : undefined}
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
                {isAdminSub && (
                  <p className="muted" style={{ fontSize: 11, margin: '8px 0 0', textAlign: 'center' }}>
                    Abonnement offert géré par l'administration
                  </p>
                )}
              </>
            ) : (
              <button
                className={p.popular ? '' : 'outline'}
                style={{ width: '100%', marginTop: 'auto' }}
                disabled={busyTier === p.tier}
                onClick={() => subscribe(p)}
              >
                {busyTier === p.tier ? '…' : "S'abonner"}
              </button>
            )}
          </div>
          );
        })}
      </div>
      <ReservationNotice variant="abonnement" style={{ maxWidth: 720, margin: '16px auto 0' }} />
      </>
      )}

      {/* ── Ponctuel : comparateur par durée + 3 espaces + salle confidentielle ── */}
      {tab === 'ponctuel' && (() => {
        const openSpaceUnavailable = durationFilter === 'heure';
        const openSpacePrice = durationFilter === 'demi' ? eurc(tarifs.open_space.demi_journee) : eurc(tarifs.open_space.journee);
        const openSpaceUnit = durationFilter === 'demi' ? '/ demi-journée' : '/ journée';

        const meetingPrice = durationFilter === 'demi'
          ? eurc(tarifs.meeting_room.demi_journee)
          : durationFilter === 'journee'
            ? eurc(tarifs.meeting_room.journee)
            : eurc(tarifs.meeting_room.heure);
        const meetingUnit = durationFilter === 'demi'
          ? '/ demi-journée'
          : durationFilter === 'journee'
            ? '/ journée'
            : '/ heure';

        let officeUnavailable = false;
        let officeUnavailableUnit = '';
        let officeUnavailableNote = '';
        let officePrice = officeCard?.price || '';
        let officeUnit = officeCard?.unit || '';

        if (officeCard) {
          if (durationFilter === 'heure') {
            officeUnavailable = true;
            officeUnavailableUnit = "à l'heure";
            officeUnavailableNote = `Non proposé à l'heure - disponible dès ${officeHalfCents != null ? 'la demi-journée' : 'la journée'}.`;
          } else if (durationFilter === 'demi') {
            if (officeHalfCents != null) {
              officePrice = eurc(officeHalfCents);
              officeUnit = '/ demi-journée';
            } else {
              officeUnavailable = true;
              officeUnavailableUnit = 'en demi-journée';
              officeUnavailableNote = 'Non proposé en demi-journée - disponible à la journée.';
            }
          } else if (durationFilter === 'journee') {
            if (officeDayCents != null) {
              officePrice = eurc(officeDayCents);
              officeUnit = '/ journée';
            } else {
              officeUnavailable = true;
              officeUnavailableUnit = 'à la journée';
              officeUnavailableNote = 'Non proposé à la journée - disponible en demi-journée.';
            }
          }
        }

        return (
          <>
            <div className="duration-bar" role="group" aria-label="Filtrer les tarifs par durée">
              <span className="duration-label">Comparer pour :</span>
              {[
                { id: 'all', label: 'Toutes les durées' },
                { id: 'heure', label: "À l'heure" },
                { id: 'demi', label: 'Demi-journée' },
                { id: 'journee', label: 'Journée' },
              ].map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`duration-pill ${durationFilter === d.id ? 'active' : ''}`}
                  onClick={() => setDurationFilter(d.id)}
                >
                  {d.label}
                </button>
              ))}
            </div>

            <div className={officeCard ? 'ponctuel-grid' : 'ponctuel-grid is-duo'}>
              {/* Open Space */}
              <article className={`card ponctuel-card ${openSpaceUnavailable ? 'is-unavailable' : ''}`}>
                <div className="space-kicker-row">
                  <span className="space-kicker">Espace partagé</span>
                </div>
                <h2 className="space-title">Open Space</h2>
                <p className="space-sub">Un poste lumineux et calme au cœur du coworking.</p>

                <div className={`hero-price ${openSpaceUnavailable ? 'unavailable-price' : ''}`}>
                  <strong>{openSpaceUnavailable ? 'Non proposé' : openSpacePrice}</strong>
                  <span className="unit">{openSpaceUnavailable ? "à l'heure" : openSpaceUnit}</span>
                </div>

                <div className="rate-rows" aria-label="Tarifs Open Space">
                  <div className={`rate-row ${durationFilter === 'demi' ? 'is-highlighted' : ''}`}>
                    <strong>{eurc(tarifs.open_space.demi_journee)}</strong>
                    <span>Demi-journée</span>
                  </div>
                  <div className={`rate-row ${durationFilter === 'journee' ? 'is-highlighted' : ''}`}>
                    <strong>{eurc(tarifs.open_space.journee)}</strong>
                    <span>Journée</span>
                  </div>
                </div>

                {openSpaceUnavailable && (
                  <div className="space-unavailable-note">
                    Non proposé à l'heure - disponible dès la demi-journée.
                  </div>
                )}

                <ul className="plan-features">
                  <li><span className="plan-check">✓</span> <span>Poste de travail en espace partagé</span></li>
                  <li><span className="plan-check">✓</span> <span>Accès libre-service à la salle confidentielle (bureau privatif), si disponible</span></li>
                </ul>

                <button
                  type="button"
                  className="outline space-cta"
                  disabled={openSpaceUnavailable}
                  onClick={goReserver}
                >
                  Réserver l'Open Space →
                </button>
              </article>

              {/* Salle de réunion */}
              <article className="card ponctuel-card featured">
                <span className="plan-badge">Idéal équipe</span>
                <div className="space-kicker-row">
                  <span className="space-kicker">Privatif · Sur réservation</span>
                </div>
                <h2 className="space-title">Salle de réunion</h2>
                <p className="space-sub">Pour vos réunions, ateliers ou rendez-vous clients.</p>

                <div className="hero-price">
                  <strong>{meetingPrice}</strong>
                  <span className="unit">{meetingUnit}</span>
                </div>

                <div className="rate-rows" aria-label="Tarifs Salle de réunion">
                  <div className={`rate-row ${durationFilter === 'heure' ? 'is-highlighted' : ''}`}>
                    <strong>{eurc(tarifs.meeting_room.heure)}</strong>
                    <span>1 heure</span>
                  </div>
                  <div className={`rate-row ${durationFilter === 'demi' ? 'is-highlighted' : ''}`}>
                    <strong>{eurc(tarifs.meeting_room.demi_journee)}</strong>
                    <span>Demi-journée</span>
                  </div>
                  <div className={`rate-row ${durationFilter === 'journee' ? 'is-highlighted' : ''}`}>
                    <strong>{eurc(tarifs.meeting_room.journee)}</strong>
                    <span>Journée</span>
                  </div>
                </div>

                <ul className="plan-features">
                  <li><span className="plan-check">✓</span> <span>Salle privative, réservée pour vous seul</span></li>
                  <li><span className="plan-check">✓</span> <span>Réservable à l'heure, demi-journée ou journée</span></li>
                </ul>

                <button
                  type="button"
                  className="space-cta"
                  onClick={goReserver}
                >
                  Réserver la salle →
                </button>
              </article>

              {/* Bureau privatif (conditionnel selon GET /api/pricing) */}
              {officeCard && (
                <article
                  className={`card ponctuel-card ${officeUnavailable ? 'is-unavailable' : ''} ${officeHighlight ? 'is-linked-highlight' : ''}`}
                >
                  <div className="space-kicker-row">
                    <span className="space-kicker">Bureau fermé · Sur disponibilité</span>
                  </div>
                  <h2 className="space-title">Bureau privatif</h2>
                  <p className="space-sub">
                    <span className="space-shared-tag">Même pièce que la salle confidentielle</span>
                  </p>

                  <div className={`hero-price ${officeUnavailable ? 'unavailable-price' : ''}`}>
                    {!officeUnavailable && officeCard.from && <span className="from-prefix">à partir de</span>}
                    <strong>{officeUnavailable ? 'Non proposé' : officePrice}</strong>
                    <span className="unit">{officeUnavailable ? officeUnavailableUnit : officeUnit}</span>
                  </div>

                  <div className="rate-rows" aria-label="Tarifs Bureau privatif">
                    {officeHalfCents != null && (
                      <div className={`rate-row ${durationFilter === 'demi' ? 'is-highlighted' : ''}`}>
                        <strong>{eurc(officeHalfCents)}</strong>
                        <span>Demi-journée</span>
                      </div>
                    )}
                    {officeDayCents != null && (
                      <div className={`rate-row ${durationFilter === 'journee' ? 'is-highlighted' : ''}`}>
                        <strong>{eurc(officeDayCents)}</strong>
                        <span>Journée</span>
                      </div>
                    )}
                  </div>

                  {officeUnavailable && (
                    <div className="space-unavailable-note">
                      {officeUnavailableNote}
                    </div>
                  )}

                  <ul className="plan-features">
                    <li><span className="plan-check">✓</span> <span>En réservation : vous privatisez la pièce rien que pour vous</span></li>
                    <li><span className="plan-check">·</span> <span className="muted">Non réservée : devient la salle confidentielle en libre-service pour l'Open Space</span></li>
                  </ul>

                  <button
                    type="button"
                    className="outline space-cta"
                    disabled={officeUnavailable}
                    onClick={goReserver}
                  >
                    Réserver le bureau →
                  </button>
                </article>
              )}
            </div>

            {/* Bandeau Salle confidentielle */}
            <div
              className="card included-banner"
              onMouseEnter={() => officeCard && setOfficeHighlight(true)}
              onMouseLeave={() => setOfficeHighlight(false)}
            >
              <div className="included-main">
                <div className="included-icon" aria-hidden="true">✓</div>
                <div>
                  <div className="included-eyebrow">Inclus avec votre venue</div>
                  <h3 className="included-title">Salle confidentielle - le bureau privatif en libre-service</h3>
                  <p className="included-desc">
                    Avec votre place en Open Space, profitez de cette pièce pour vos appels et moments de tranquillité, uniquement lorsqu'elle est disponible (non réservée et non occupée) - rien à réserver.
                  </p>
                </div>
              </div>
              <span className="included-pill">0 € · Libre-service</span>
            </div>

            {/* Bandeau de réassurance */}
            <div className="card reassurance-bar">
              <div>
                <h3 className="reassurance-title">Accès ponctuel - sans abonnement</h3>
                <p className="reassurance-text">
                  Réservez à la séance, payez en ligne au moment de réserver.{noteSamedi && ` ${noteSamedi}`}
                </p>
              </div>
              <button
                type="button"
                className="reassurance-link"
                onClick={() => setTab('abonnement')}
              >
                Voir les abonnements →
              </button>
            </div>
          </>
        );
      })()}

      {/* ── Privatisation : Bureau Privé sur devis ────────────────────────── */}
      {tab === 'privatisation' && (
      <div className="card bureau-card">
        <div>
          <span className="badge grey">Entreprises & indépendants</span>
          <h3 style={{ margin: '8px 0 4px' }}>Bureau privatif - Longue durée</h3>
          <p className="muted" style={{ margin: '0 0 10px' }}>Un espace privatisé, un contrat sur mesure au trimestre ou à l'année.</p>
          {bureauForfaits && (
            <p className="muted" style={{ margin: '0 0 10px', fontSize: 14 }}>
              Pour {bureauForfaits} seulement, le bureau privatif se réserve en ligne, sans devis, dans l'onglet{' '}
              <button type="button" className="link-action" style={{ fontSize: 'inherit' }} onClick={() => setTab('ponctuel')}>Ponctuel</button>.
            </p>
          )}
          <ul className="features">
            <li>Espace entièrement privatisé</li>
            <li>Contrat longue durée personnalisé</li>
            <li>Accès complet aux espaces communs</li>
          </ul>
        </div>
        <div className="bureau-cta">
          <div className="plan-price"><strong>Sur devis</strong></div>
          <button onClick={() => setDevis(true)}>Demander un devis</button>
        </div>
      </div>
      )}

      {/* Sur l'onglet Ponctuel, les cartes disent déjà tout : la note ne redit rien. */}
      {tab !== 'ponctuel' && (
      <p className="muted" style={{ fontSize: 13, margin: '18px 0 0' }}>
        <strong>Salle confidentielle</strong> : incluse avec toute réservation d'open space, quelle que soit la
        formule. Rien à réserver, rien à payer. Elle reste en accès libre, sauf lorsque cette même pièce est
        privatisée en bureau privatif.
      </p>
      )}

      <p className="muted" style={{ textAlign: 'center', marginTop: 18 }}>
        <Link to="/">← Retour à l'accueil</Link>
      </p>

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
                  <div className="muted" style={{ fontSize: 12 }}>Différence à régler aujourd'hui</div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--navy)' }}>
                    {previewAmountCents(changeModal.preview) != null
                      ? eurc(previewAmountCents(changeModal.preview))
                      : 'Calculée au paiement'}
                  </div>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  Ce montant est facturé dès confirmation sur le moyen de paiement enregistré pour votre abonnement actuel. Si votre banque demande une validation (3-D Secure), le changement de formule ne prend effet qu'une fois le paiement confirmé.
                </p>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 10, fontSize: 14, margin: '12px 0 18px' }}>
                <p style={{ margin: 0 }}>
                  <strong>Aucun paiement aujourd'hui</strong> : aucun montant ne sera prélevé ni remboursé immédiatement.
                </p>
                <p className="muted" style={{ margin: 0 }}>
                  Vous conservez tous les avantages de votre formule actuelle (<strong>{TIER_NAMES[currentTier] || currentTier}</strong>) jusqu'à votre prochaine facturation
                  {user.current_period_end ? <> le <strong>{fmtDate(user.current_period_end)}</strong></> : ''}.
                </p>
                <p className="muted" style={{ margin: 0 }}>
                  La formule <strong>{changeModal.plan.name}</strong> ({eurc(changeModal.plan.price)} / mois) prendra effet automatiquement à cette date.
                </p>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="outline"
                disabled={confirmBusy}
                onClick={() => setChangeModal(null)}
              >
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
                {changeModal.mode === 'upgrade'
                  ? "Confirmer l'upgrade"
                  : 'Confirmer le downgrade'}
              </ActionButton>
            </div>
          </div>
        </div>
      )}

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
              engagement de durée et résiliable à tout moment depuis votre espace membre.
            </p>
            <label className="consent" style={{ margin: '14px 0 18px' }}>
              <input
                type="checkbox"
                checked={cgvAccepted}
                onChange={(e) => setCgvAccepted(e.target.checked)}
              />
              <span>
                J'accepte les <Link to="/cgv" target="_blank">conditions générales de vente</Link>{' '}
                (prélèvement mensuel reconduit tacitement jusqu'à résiliation).
              </span>
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="outline"
                disabled={confirmBusy}
                onClick={() => setSubscribeModal(null)}
              >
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

      {devis && (
        <ContactModal
          onClose={() => setDevis(false)}
          initialSubject="Location du bureau privatif (longue durée)"
          source="devis_bureau_prive"
          title="Demander un devis"
          intro="Contrat longue durée personnalisé. Laissez-nous vos coordonnées et décrivez votre besoin."
        />
      )}
      </div>
      </main>
    </>
  );
}
