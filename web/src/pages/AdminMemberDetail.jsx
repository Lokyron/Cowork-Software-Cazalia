import { useEffect, useState, useCallback, useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import DangerDelete from '../components/DangerDelete.jsx';
import SubGiftEmailModal from '../components/SubGiftEmailModal.jsx';
import ForcePasswordChangeModal from '../components/ForcePasswordChangeModal.jsx';
import PasswordInput from '../components/PasswordInput.jsx';
import ReservationTimeline from '../components/ReservationTimeline.jsx';
import AdminMemberBooking from '../components/AdminMemberBooking.jsx';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import { checkPassword, PASSWORD_MIN_LENGTH, PASSWORD_RULE } from '../password.js';
import { addMonthsStr, fmtDateTime } from '../time.js';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCalendar,
  IconCheckCircle,
  IconCopy,
  IconCreditCard,
  IconExternalLink,
  IconBuilding,
  IconKey,
  IconMail,
  IconPhone,
  IconPlus,
  IconShield,
  IconUsers,
  IconWifi,
} from '../components/Icons.jsx';

const SUB_TIERS = [
  { value: 'ESSENTIEL', title: 'Essentiel', desc: '12 j/mois Open Space' },
  { value: 'CONFORT', title: 'Confort', desc: 'Open Space illimité, −50 % salle' },
  { value: 'PREMIUM', title: 'Premium', desc: 'Tout illimité' },
];
const TIER_NAMES = { NONE: 'Aucun', ESSENTIEL: 'Essentiel', CONFORT: 'Confort', PREMIUM: 'Premium' };
const ESSENTIEL_QUOTA_DAYS = 12;

const parisDateInputFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
const frDateFmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric' });
const toParisDateInput = (iso) => (iso ? parisDateInputFmt.format(new Date(iso)) : '');
const todayParisStr = () => parisDateInputFmt.format(new Date());
const fmtEuros = (cents) => `${((Number(cents) || 0) / 100).toFixed(2).replace('.', ',')} €`;

const AVATAR_COLORS = ['#40566a', '#b85f3e', '#6E8A7B', '#2F4150', '#9C4E31', '#4d6b5c'];
const avatarColor = (id) => AVATAR_COLORS[Number(id || 0) % AVATAR_COLORS.length];
const getInitials = (m) => {
  const f = (m.first_name || m.display_name || '')[0] || '';
  const l = (m.last_name || '')[0] || '';
  return `${f}${l}`.toUpperCase() || 'M';
};

function CopyableMeta({ Icon, value, fallback = 'Non renseigné', title }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard?.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* ignore */ }
  };

  if (!value) {
    return (
      <span className="crm-meta-item">
        <Icon size={13} /> <span>{fallback}</span>
      </span>
    );
  }

  return (
    <span className="crm-meta-item crm-meta-copyable" onDoubleClick={copy} title={`${title || value} (double-clic pour copier)`}>
      <Icon size={13} />
      <span className="crm-meta-val">{value}</span>
      <button
        type="button"
        className="crm-copy-btn"
        onClick={copy}
        aria-label={`Copier ${title || value}`}
        title="Copier"
      >
        <IconCopy size={12} />
        {copied && <span className="crm-copied-tag">Copié</span>}
      </button>
    </span>
  );
}

export default function AdminMemberDetail() {
  const { toast } = useToast();
  const { id } = useParams();
  const memberId = Number(id);
  const navigate = useNavigate();

  const [data, setData] = useState(null);
  const [tab, setTab] = useState('overview');
  const [info, setInfo] = useState(null);
  const [crmNote, setCrmNote] = useState('');
  const [subForm, setSubForm] = useState({ tier: 'ESSENTIEL', limited: false, expires_at: '', note: '' });
  const [subBusy, setSubBusy] = useState(false);
  const [subEmailPreview, setSubEmailPreview] = useState(null);
  const [pwd, setPwd] = useState('');
  const [resetLink, setResetLink] = useState(null);
  const [forcePwdOpen, setForcePwdOpen] = useState(false);
  const [resaFilter, setResaFilter] = useState('all');
  const [bookingOpen, setBookingOpen] = useState(false);
  const [deletionBusy, setDeletionBusy] = useState(false);
  const infoAct = useActionState();
  const subAct = useActionState();

  const load = useCallback(async () => {
    const r = await api.get(`/admin/members/${memberId}`);
    setData(r);
    setInfo({
      first_name: r.member.first_name || '',
      last_name: r.member.last_name || '',
      email: r.member.email || '',
      phone: r.member.phone || '',
      client_type: r.member.client_type || 'individual',
      company_name: r.member.company_name || '',
      siren: r.member.siren || '',
      vat_number: r.member.vat_number || '',
      billing_address: r.member.billing_address || '',
      role: r.member.role || 'member',
      notify_booking: Boolean(r.member.notify_booking),
      notify_marketing: Boolean(r.member.notify_marketing),
    });
    setCrmNote(r.member.subscription_admin_note || '');
    const isAdminSub = r.member.subscription_source === 'admin' && r.member.subscription_status === 'active';
    setSubForm({
      tier: isAdminSub && r.member.subscription_tier !== 'NONE' ? r.member.subscription_tier : 'ESSENTIEL',
      limited: isAdminSub && !!r.member.current_period_end,
      expires_at: isAdminSub && r.member.current_period_end ? toParisDateInput(r.member.current_period_end) : addMonthsStr(todayParisStr(), 1),
      note: r.member.subscription_admin_note || '',
    });
  }, [memberId]);

  useEffect(() => { load(); }, [load]);

  const saveInfo = async (e) => {
    e.preventDefault();
    try {
      await infoAct.run(async () => {
        await api.put(`/admin/users/${memberId}`, info);
        toast.ok('Informations mises à jour');
        load();
      });
    } catch (err) { toast.error('Mise à jour impossible', msg(err.code)); }
  };

  const saveNote = async () => {
    try {
      await api.patch(`/admin/users/${memberId}/note`, { note: crmNote });
      toast.ok('Note interne enregistrée');
      load();
    } catch (err) { toast.error('Enregistrement impossible', msg(err.code)); throw err; }
  };

  const setPassword = async () => {
    const faiblesse = checkPassword(pwd);
    if (faiblesse) {
      toast.error('Mot de passe invalide', faiblesse);
      throw new Error('weak_password');
    }
    try {
      await api.post(`/admin/users/${memberId}/password`, { new_password: pwd });
      setPwd('');
      toast.ok('Mot de passe défini', 'Le membre a été déconnecté.');
    } catch (err) { toast.error('Erreur', msg(err.code)); throw err; }
  };

  const sendResetLink = async () => {
    setResetLink(null);
    try {
      const res = await api.post(`/admin/users/${memberId}/reset-link`);
      if (res.email_sent) toast.ok('Lien de réinitialisation envoyé', `Envoyé à ${res.email}.`);
      else { setResetLink(res.reset_url); toast.ok('Lien généré', 'SMTP non configuré — à transmettre manuellement.'); }
    } catch (err) { toast.error('Envoi impossible', msg(err.code)); throw err; }
  };

  const markVerified = async () => {
    try {
      await api.post(`/admin/users/${memberId}/verify-email`);
      toast.ok('Adresse vérifiée', 'Le membre peut désormais réserver.');
      load();
    } catch (err) { toast.error('Erreur', msg(err.code)); throw err; }
  };

  const grantSub = async (e) => {
    e.preventDefault();
    setSubBusy(true);
    try {
      await subAct.run(async () => {
        await api.put(`/admin/users/${memberId}/subscription`, {
          tier: subForm.tier,
          expires_at: subForm.limited ? subForm.expires_at : null,
          note: subForm.note || null,
        });
        toast.ok('Abonnement offert enregistré');
        load();
      });
    } catch (err) { toast.error('Erreur', msg(err.code)); }
    setSubBusy(false);
  };

  const revokeSub = async () => {
    setSubBusy(true);
    try {
      await api.del(`/admin/users/${memberId}/subscription`);
      toast.ok('Abonnement offert retiré');
      load();
    } catch (err) { toast.error('Erreur', msg(err.code)); throw err; } finally { setSubBusy(false); }
  };

  const openSubEmailPreview = async () => {
    setSubBusy(true);
    try {
      const preview = await api.get(`/admin/users/${memberId}/subscription/preview`);
      setSubEmailPreview(preview);
    } catch (err) { toast.error('Erreur', msg(err.code)); throw err; } finally { setSubBusy(false); }
  };

  const notifySub = async () => {
    setSubBusy(true);
    try {
      await api.post(`/admin/users/${memberId}/subscription/notify`);
      setSubEmailPreview(null);
      toast.ok('E-mail envoyé', 'Confirmation envoyée au membre.');
    } catch (err) { toast.error('Envoi impossible', msg(err.code)); }
    setSubBusy(false);
  };

  const cancelDeletionRequest = async () => {
    setDeletionBusy(true);
    try {
      await api.post(`/admin/users/${memberId}/cancel-deletion`);
      toast.ok('Demande annulée', 'Le compte du membre a été réactivé.');
      await load();
    } catch (err) {
      toast.error('Erreur', err.message || msg(err.code));
    } finally {
      setDeletionBusy(false);
    }
  };

  const deleteMemberNow = async () => {
    if (!window.confirm(`Supprimer définitivement le compte de ${data.member.display_name} ? Cette action est irréversible.`)) {
      return;
    }
    setDeletionBusy(true);
    try {
      await api.del(`/admin/users/${memberId}`, { confirm: 'SUPPRIMER' });
      toast.ok('Compte supprimé');
      navigate('/admin/membres', { replace: true });
    } catch (err) {
      toast.error('Suppression impossible', err.message || msg(err.code));
      setDeletionBusy(false);
    }
  };

  const reservations = data?.reservations || [];
  const payments = data?.payments || [];

  const filteredResas = useMemo(() => {
    if (resaFilter === 'confirmed') return reservations.filter((r) => r.status === 'confirmed');
    if (resaFilter === 'canceled') return reservations.filter((r) => r.status !== 'confirmed');
    return reservations;
  }, [reservations, resaFilter]);

  const totalSpentCents = useMemo(
    () => payments.reduce((acc, p) => acc + Math.max(0, (Number(p.paid_cents) || 0) - (Number(p.refunded_cents) || 0)), 0),
    [payments]
  );

  if (!data) {
    return (
      <div className="card">
        <p className="muted" style={{ margin: 0 }}>Chargement de la fiche client…</p>
      </div>
    );
  }

  const m = data.member;
  const setI = (k) => (e) => setInfo((f) => ({ ...f, [k]: e.target.value }));
  const setIBool = (k) => (e) => setInfo((f) => ({ ...f, [k]: e.target.checked }));
  const subActive = m.subscription_status === 'active' || m.subscription_status === 'past_due';
  const isStripeSub = subActive && m.subscription_source === 'stripe';
  const isAdminSub = subActive && m.subscription_source === 'admin';
  const nextResa = reservations.find((r) => r.status === 'confirmed' && new Date(r.start_at) >= new Date());

  const renderResaItem = (r) => (
    <div key={r.id} className="crm-resa-item">
      <div className="crm-resa-top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="crm-resa-ref">{r.ref || `#${r.id}`}</span>
          <strong>{r.space_name}</strong>
          <span className={`badge ${r.status === 'confirmed' ? 'green' : 'red'}`}>
            {r.status === 'confirmed' ? 'Confirmée' : 'Annulée'}
          </span>
        </div>
        <span className="muted" style={{ fontSize: 12.5 }}>
          {fmtDateTime(r.start_at)} → {fmtDateTime(r.end_at)}
        </span>
      </div>
      {(r.access_pin || r.voucher_code) && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {r.access_pin && (
            <span className="crm-pin-chip"><IconKey size={12} /> PIN : {r.access_pin}</span>
          )}
          {r.voucher_code && (
            <span className="crm-pin-chip"><IconWifi size={12} /> Wi-Fi : {r.voucher_code}</span>
          )}
        </div>
      )}
      <ReservationTimeline events={r.events || []} />
    </div>
  );

  return (
    <div className="crm-page">
      <div style={{ marginBottom: 14 }}>
        <Link to="/admin/membres" className="crm-back-link">
          <IconArrowLeft size={15} /> Retour à l’annuaire des membres
        </Link>
      </div>

      {/* Bandeau d'alerte contextuel */}
      {m.deletion_requested_at && (
        <div className="crm-alert-banner danger" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <IconAlertTriangle size={18} />
            <span>
              <strong>Suppression de compte demandée :</strong> le {fmtDateTime(m.deletion_requested_at)}.
              {m.deletion_scheduled_at ? ` Suppression automatique prévue le ${fmtDateTime(m.deletion_scheduled_at)}.` : ''}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="outline small"
              disabled={deletionBusy}
              onClick={cancelDeletionRequest}
            >
              Annuler la demande / Réactiver le compte
            </button>
            <button
              type="button"
              className="danger small"
              disabled={deletionBusy}
              onClick={deleteMemberNow}
            >
              Supprimer définitivement
            </button>
          </div>
        </div>
      )}

      {m.role !== 'admin' && !m.email_verified && (
        <div className="crm-alert-banner warn">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <IconAlertTriangle size={18} />
            <span><strong>Adresse e-mail non confirmée :</strong> ce membre ne peut pas encore réserver en ligne.</span>
          </div>
          <ActionButton className="outline small" onClick={markVerified} successLabel="Vérifiée !">
            Marquer l’adresse comme vérifiée
          </ActionButton>
        </div>
      )}

      {m.subscription_status === 'past_due' && (
        <div className="crm-alert-banner danger">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <IconAlertTriangle size={18} />
            <span><strong>Incident de paiement Stripe :</strong> la dernière échéance d’abonnement a échoué.</span>
          </div>
        </div>
      )}

      {/* En-tête Fiche Client */}
      <div className="card crm-hero-card">
        <div className="crm-client-hero">
          <div className="crm-client-identity">
            <div className="crm-avatar crm-avatar-lg" style={{ background: avatarColor(m.id) }}>
              {getInitials(m)}
            </div>
            <div>
              <h1 className="crm-client-title">
                <span>{m.display_name}</span>
                {m.role === 'admin' && <span className="badge grey">Administrateur</span>}
                {m.role !== 'admin' && (
                  m.email_verified
                    ? <span className="badge green">E-mail vérifié</span>
                    : <span className="badge red">E-mail non vérifié</span>
                )}
                {m.totp_enabled && <span className="badge grey">2FA active</span>}
                <span className={`badge ${m.notify_marketing ? 'green' : 'grey'}`}>
                  {m.notify_marketing ? 'Newsletter : Acceptée' : 'Newsletter : Refusée'}
                </span>
                <span className={`badge ${m.notify_booking ? 'green' : 'grey'}`}>
                  {m.notify_booking ? 'E-mails réservation : Activés' : 'E-mails réservation : Désactivés'}
                </span>
                {m.client_type === 'company' ? (
                  <span className="badge" style={{ background: 'rgba(37, 52, 65, 0.12)', color: 'var(--ink)' }}>
                    Professionnel / Société
                    {m.company_name ? ` · ${m.company_name}` : ''}
                    {m.siren ? ` (${m.siren})` : ''}
                  </span>
                ) : (
                  <span className="badge grey">Particulier</span>
                )}
              </h1>
              <div className="crm-client-meta">
                <CopyableMeta Icon={IconMail} value={m.email} title="l’e-mail" />
                <CopyableMeta Icon={IconPhone} value={m.phone} fallback="Tél. non renseigné" title="le téléphone" />
                <CopyableMeta
                  Icon={IconBuilding}
                  value={m.billing_address}
                  fallback="Adresse de facturation non renseignée"
                  title="l’adresse de facturation"
                />
                <span className="crm-meta-item"><IconCalendar size={13} /> Membre depuis le {frDateFmt.format(new Date(m.created_at))}</span>
                {m.discovery_source && (
                  <span className="crm-meta-item">Connu via : {m.discovery_source}</span>
                )}
              </div>
            </div>
          </div>

          <div className="crm-header-actions">
            <button type="button" onClick={() => setBookingOpen(true)}>
              <IconPlus size={15} /> Réserver un créneau
            </button>
            <ActionButton className="outline" onClick={sendResetLink} loadingLabel="Envoi…" successLabel="Envoyé !">
              <IconMail size={15} /> Lien reset
            </ActionButton>
            <button type="button" className="outline" onClick={() => setForcePwdOpen(true)}>
              Forcer le changement de mot de passe
            </button>
          </div>
        </div>

        {resetLink && (
          <div className="crm-reset-box">
            <input readOnly value={resetLink} onFocus={(e) => e.target.select()} />
            <button type="button" className="small outline" onClick={() => { navigator.clipboard?.writeText(resetLink); toast.ok('Lien copié'); }}>
              <IconCopy size={13} /> Copier
            </button>
          </div>
        )}

        <div className="crm-client-stats">
          <div className="crm-stat-box">
            <div className="crm-stat-label">Abonnement</div>
            <div className="crm-stat-val">{subActive ? (TIER_NAMES[m.subscription_tier] || m.subscription_tier) : 'Aucun'}</div>
            <div className="crm-stat-sub">
              {isStripeSub && `Stripe${m.current_period_end ? ` · jusqu'au ${frDateFmt.format(new Date(m.current_period_end))}` : ''}`}
              {isAdminSub && `Offert${m.current_period_end ? ` · jusqu'au ${frDateFmt.format(new Date(m.current_period_end))}` : ' · illimité'}`}
              {!subActive && 'À la carte'}
            </div>
          </div>

          <div className="crm-stat-box">
            <div className="crm-stat-label">Quota Open Space</div>
            <div className="crm-stat-val">
              {subActive && m.subscription_tier === 'ESSENTIEL'
                ? `${m.open_space_quota_used} / ${ESSENTIEL_QUOTA_DAYS} j`
                : (subActive ? 'Illimité' : 'À la carte')}
            </div>
            <div className="crm-stat-sub">
              {subActive && m.subscription_tier === 'ESSENTIEL' ? 'Période en cours' : 'Selon formule'}
            </div>
          </div>

          <div className="crm-stat-box">
            <div className="crm-stat-label">Réservations</div>
            <div className="crm-stat-val">{reservations.length} créneau(x)</div>
            <div className="crm-stat-sub">
              {nextResa ? `Prochaine : ${fmtDateTime(nextResa.start_at)}` : 'Aucune à venir'}
            </div>
          </div>

          <div className="crm-stat-box">
            <div className="crm-stat-label">Total encaissé (résas)</div>
            <div className="crm-stat-val">{fmtEuros(totalSpentCents)}</div>
            <div className="crm-stat-sub">{payments.length} transaction(s)</div>
          </div>
        </div>
      </div>

      {/* Onglets Fiche Client */}
      <div className="crm-tabs" role="tablist">
        {[
          { id: 'overview', label: 'Vue d’ensemble', Icon: IconUsers },
          { id: 'profile', label: 'Identité & Sécurité', Icon: IconShield },
          { id: 'subscription', label: 'Abonnement & Avantages', Icon: IconCreditCard },
          { id: 'reservations', label: `Réservations & Accès (${reservations.length})`, Icon: IconCalendar },
          { id: 'payments', label: `Paiements (${payments.length})`, Icon: IconCheckCircle },
        ].map(({ id: tabId, label, Icon }) => (
          <button
            key={tabId}
            type="button"
            role="tab"
            aria-selected={tab === tabId}
            className={`crm-tab-btn ${tab === tabId ? 'active' : ''}`}
            onClick={() => setTab(tabId)}
          >
            <Icon size={15} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1 : VUE D'ENSEMBLE */}
      {tab === 'overview' && (
        <div className="crm-grid-2">
          <div className="stack">
            <div className="card">
              <div className="flex-between" style={{ marginBottom: 12 }}>
                <h2 style={{ margin: 0 }}>Réservations récentes</h2>
                <button type="button" className="outline small" onClick={() => setTab('reservations')}>Tout voir</button>
              </div>
              {reservations.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>Aucune réservation enregistrée pour ce membre.</p>
              ) : (
                <div className="stack">{reservations.slice(0, 3).map(renderResaItem)}</div>
              )}
            </div>

            <div className="card">
              <div className="flex-between" style={{ marginBottom: 8 }}>
                <h2 style={{ margin: 0 }}>Abonnement en cours</h2>
                <button type="button" className="outline small" onClick={() => setTab('subscription')}>Gérer</button>
              </div>
              {subActive ? (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <strong>{TIER_NAMES[m.subscription_tier] || m.subscription_tier}</strong>
                    <span className={`badge ${isAdminSub ? 'green' : 'grey'}`}>
                      {isAdminSub ? 'Offert (Admin)' : 'Stripe'}
                    </span>
                  </div>
                  {m.subscription_tier === 'ESSENTIEL' && (
                    <div style={{ margin: '8px 0' }}>
                      <div className="crm-quota-bar">
                        <div className="crm-quota-fill" style={{ width: `${Math.min(100, (m.open_space_quota_used / ESSENTIEL_QUOTA_DAYS) * 100)}%` }} />
                      </div>
                      <div className="crm-quota-text">{m.open_space_quota_used} / {ESSENTIEL_QUOTA_DAYS} jours Open Space consommés</div>
                    </div>
                  )}
                  <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                    {m.current_period_end
                      ? `Échéance / renouvellement le ${frDateFmt.format(new Date(m.current_period_end))}`
                      : 'Sans limite de durée'}
                  </p>
                </div>
              ) : (
                <p className="muted" style={{ margin: 0 }}>Aucun abonnement actif. Ce membre réserve au tarif à la carte.</p>
              )}
            </div>
          </div>

          <div className="stack">
            <div className="card">
              <h2 style={{ marginTop: 0 }}>Mémo interne (CRM)</h2>
              <div className="field">
                <label>Note visible uniquement par les administrateurs</label>
                <textarea
                  rows={4}
                  maxLength={500}
                  value={crmNote}
                  onChange={(e) => setCrmNote(e.target.value)}
                  placeholder="Préférences, contexte entreprise, partenariat, suivi commercial…"
                />
              </div>
              <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                <ActionButton className="small" onClick={saveNote} successLabel="Note enregistrée !">Enregistrer la note</ActionButton>
              </div>
            </div>

            <div className="card">
              <h2 style={{ marginTop: 0 }}>Compte &amp; sécurité</h2>
              <div className="crm-kv-list">
                <div><span>Vérification e-mail</span><strong>{m.email_verified ? 'Confirmée' : 'En attente'}</strong></div>
                <div><span>Double authentification (2FA)</span><strong>{m.totp_enabled ? 'Activée' : 'Désactivée'}</strong></div>
                <div><span>Inscription</span><strong>{frDateFmt.format(new Date(m.created_at))}</strong></div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2 : IDENTITÉ & SÉCURITÉ */}
      {tab === 'profile' && (
        <div className="crm-grid-2">
          <form onSubmit={saveInfo} className="card">
            <h2 style={{ marginTop: 0 }}>Informations personnelles</h2>
            <div className="row">
              <div className="field"><label>Prénom</label><input value={info.first_name} onChange={setI('first_name')} required /></div>
              <div className="field"><label>Nom</label><input value={info.last_name} onChange={setI('last_name')} required /></div>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div className="field"><label>Email</label><input type="email" value={info.email} onChange={setI('email')} required /></div>
              <div className="field"><label>Téléphone</label><input type="tel" value={info.phone} onChange={setI('phone')} required /></div>
            </div>
            <div className="field" style={{ marginTop: 12 }}>
              <label>Adresse de facturation</label>
              <textarea
                rows={3}
                value={info.billing_address}
                onChange={setI('billing_address')}
                placeholder="N°, rue, code postal, ville"
              />
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div className="field" style={{ maxWidth: 240 }}>
                <label>Statut client</label>
                <select value={info.client_type || 'individual'} onChange={setI('client_type')}>
                  <option value="individual">Particulier</option>
                  <option value="company">Professionnel / Société</option>
                </select>
              </div>
              <div className="field" style={{ maxWidth: 220 }}>
                <label>Rôle sur la plateforme</label>
                <select value={info.role} onChange={setI('role')}>
                  <option value="member">Membre</option>
                  <option value="admin">Administrateur</option>
                </select>
              </div>
            </div>
            {info.client_type === 'company' && (
              <div className="row" style={{ marginTop: 12 }}>
                <div className="field">
                  <label>Raison sociale</label>
                  <input value={info.company_name || ''} onChange={setI('company_name')} placeholder="Nom de la société" />
                </div>
                <div className="field">
                  <label>SIREN / SIRET</label>
                  <input value={info.siren || ''} onChange={setI('siren')} placeholder="9 ou 14 chiffres" />
                </div>
                <div className="field">
                  <label>N° TVA intracommunautaire</label>
                  <input value={info.vat_number || ''} onChange={setI('vat_number')} placeholder="FR..." />
                </div>
              </div>
            )}
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border, #e5e7eb)' }}>
              <label style={{ display: 'block', marginBottom: 8, fontWeight: 600 }}>
                Préférences d’e-mails (avec l’accord du membre)
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={!!info.notify_booking}
                  onChange={setIBool('notify_booking')}
                />
                Recevoir les e-mails liés aux réservations
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, fontWeight: 400 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={!!info.notify_marketing}
                  onChange={setIBool('notify_marketing')}
                />
                Recevoir la newsletter Cazalia (actualités, offres…)
              </label>
            </div>
            <ActionButton type="submit" actionState={infoAct.state} successLabel="Enregistré !" style={{ marginTop: 16 }}>
              Enregistrer les informations
            </ActionButton>
          </form>

          <div className="stack">
            {m.role !== 'admin' && !m.email_verified && (
              <div className="card">
                <h2 style={{ marginTop: 0 }}>Vérification d’e-mail</h2>
                <p className="muted" style={{ marginTop: 0 }}>
                  Cette adresse n’a pas encore été confirmée : le membre ne peut pas réserver.
                </p>
                <ActionButton className="outline" onClick={markVerified} successLabel="Vérifiée !">
                  Marquer l’adresse comme vérifiée
                </ActionButton>
              </div>
            )}

            <div className="card">
              <h2 style={{ marginTop: 0 }}>Mot de passe</h2>
              <div className="field">
                <label>Définir un nouveau mot de passe</label>
                <PasswordInput
                  placeholder={`≥ ${PASSWORD_MIN_LENGTH} caractères`}
                  title={PASSWORD_RULE}
                  value={pwd}
                  onChange={(e) => setPwd(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <ActionButton onClick={setPassword} successLabel="Défini !">Définir</ActionButton>
                <ActionButton className="outline" onClick={sendResetLink} loadingLabel="Envoi…" successLabel="Envoyé !">
                  <IconMail size={14} /> Envoyer lien reset
                </ActionButton>
                <button type="button" className="outline" onClick={() => setForcePwdOpen(true)}>
                  Forcer le changement de mot de passe
                </button>
              </div>
            </div>

            <DangerDelete
              title="Supprimer ce compte"
              warning={`Action définitive et irréversible. Le compte de ${m.display_name}, ses réservations et son historique seront supprimés.`}
              buttonLabel="Supprimer ce membre"
              onConfirm={async () => {
                await api.del(`/admin/users/${memberId}`, { confirm: 'SUPPRIMER' });
                navigate('/admin/membres', { replace: true });
              }}
            />
          </div>
        </div>
      )}

      {/* TAB 3 : ABONNEMENT & AVANTAGES */}
      {tab === 'subscription' && (
        <div className="card">
          <div className="flex-between" style={{ marginBottom: 12 }}>
            <h2 style={{ margin: 0 }}>Gestion de l’abonnement</h2>
            {isAdminSub && <span className="badge green">Offert ({TIER_NAMES[m.subscription_tier] || m.subscription_tier})</span>}
            {isStripeSub && <span className="badge grey">Stripe ({TIER_NAMES[m.subscription_tier] || m.subscription_tier})</span>}
            {!subActive && <span className="muted" style={{ fontSize: 13 }}>Aucun abonnement actif</span>}
          </div>

          {isStripeSub ? (
            <p className="muted" style={{ margin: 0 }}>
              Ce membre dispose d’un abonnement payant géré via Stripe
              {m.current_period_end ? ` (période jusqu’au ${frDateFmt.format(new Date(m.current_period_end))})` : ''}.
              {m.subscription_cancel_at_period_end ? ' Résiliation programmée en fin de période.' : ''}
              {' '}Il ne peut pas être remplacé par un abonnement offert tant qu’il est actif.
            </p>
          ) : (
            <form onSubmit={grantSub}>
              <div className="crm-tier-cards">
                {SUB_TIERS.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    className={`crm-tier-option ${subForm.tier === t.value ? 'selected' : ''}`}
                    onClick={() => setSubForm((f) => ({ ...f, tier: t.value }))}
                  >
                    <strong>{t.title}</strong>
                    <span>{t.desc}</span>
                  </button>
                ))}
              </div>

              <div className="row">
                <div className="field">
                  <label>Durée</label>
                  <select
                    value={subForm.limited ? 'limited' : 'unlimited'}
                    onChange={(e) => setSubForm((f) => ({ ...f, limited: e.target.value === 'limited' }))}
                  >
                    <option value="unlimited">Sans limite de durée</option>
                    <option value="limited">Jusqu’à une date d’échéance</option>
                  </select>
                </div>
                {subForm.limited && (
                  <div className="field">
                    <label>Date d’échéance (inclus jusqu’au soir)</label>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="date"
                        required
                        min={todayParisStr()}
                        value={subForm.expires_at}
                        onChange={(e) => setSubForm((f) => ({ ...f, expires_at: e.target.value }))}
                        style={{ maxWidth: 180 }}
                      />
                      {[1, 3, 6, 12].map((months) => (
                        <button
                          key={months}
                          type="button"
                          className="outline small"
                          onClick={() => setSubForm((f) => ({ ...f, expires_at: addMonthsStr(todayParisStr(), months) }))}
                        >
                          +{months === 12 ? '1 an' : `${months} mois`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="field" style={{ marginTop: 12 }}>
                <label>Note interne (optionnelle)</label>
                <input
                  type="text"
                  maxLength={200}
                  placeholder="Ex. Ami, gagnant concours, partenariat…"
                  value={subForm.note}
                  onChange={(e) => setSubForm((f) => ({ ...f, note: e.target.value }))}
                />
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
                <ActionButton type="submit" actionState={subAct.state} disabled={subBusy} successLabel="Enregistré !">
                  {isAdminSub ? 'Mettre à jour l’abonnement offert' : 'Attribuer l’abonnement offert'}
                </ActionButton>
                {isAdminSub && (
                  <>
                    <ActionButton className="outline" onClick={openSubEmailPreview} disabled={subBusy} loadingLabel="Chargement…" successLabel="Prêt">
                      ✉︎ Prévisualiser &amp; envoyer l’e-mail
                    </ActionButton>
                    <ActionButton className="danger outline" onClick={revokeSub} disabled={subBusy} loadingLabel="Retrait…" successLabel="Retiré">
                      Retirer l’abonnement offert
                    </ActionButton>
                  </>
                )}
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 4 : RÉSERVATIONS & ACCÈS */}
      {tab === 'reservations' && (
        <div className="card">
          <div className="flex-between" style={{ marginBottom: 12, gap: 10 }}>
            <div className="crm-pills">
              {[
                { id: 'all', label: `Toutes (${reservations.length})` },
                { id: 'confirmed', label: 'Confirmées' },
                { id: 'canceled', label: 'Annulées' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`crm-pill ${resaFilter === p.id ? 'active' : ''}`}
                  onClick={() => setResaFilter(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <button type="button" className="small" onClick={() => setBookingOpen(true)}>
              <IconPlus size={14} /> Réserver un créneau
            </button>
          </div>
          {filteredResas.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>Aucune réservation dans cette catégorie.</p>
          ) : (
            <div className="stack">{filteredResas.map(renderResaItem)}</div>
          )}
        </div>
      )}

      {/* TAB 5 : PAIEMENTS */}
      {tab === 'payments' && (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Réf.</th>
                  <th>Espace / Créneau</th>
                  <th>Moyen</th>
                  <th>Montant payé</th>
                  <th>Statut</th>
                  <th>Reçu</th>
                </tr>
              </thead>
              <tbody>
                {payments.length === 0 ? (
                  <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 26 }}>Aucun paiement de réservation enregistré.</td></tr>
                ) : payments.map((p) => (
                  <tr key={p.id}>
                    <td><span className="crm-resa-ref">{p.ref || `#${p.id}`}</span></td>
                    <td>
                      <strong>{p.space_name || 'Espace'}</strong>
                      <div className="crm-member-sub">{fmtDateTime(p.start_at)}</div>
                    </td>
                    <td className="muted">{p.payment_method || 'Stripe'}</td>
                    <td>
                      <strong>{fmtEuros(p.paid_cents)}</strong>
                      {p.refunded_cents > 0 && <div className="crm-member-sub">Remboursé : {fmtEuros(p.refunded_cents)}</div>}
                    </td>
                    <td>
                      <span className={`badge ${p.payment_status === 'paid' ? 'green' : (p.payment_status === 'refunded' ? 'grey' : 'red')}`}>
                        {p.payment_status === 'paid' ? 'Payé' : (p.payment_status === 'refunded' ? 'Remboursé' : p.payment_status)}
                      </span>
                    </td>
                    <td>
                      {p.receipt_url ? (
                        <a href={p.receipt_url} target="_blank" rel="noreferrer" className="crm-receipt-link">
                          Reçu <IconExternalLink size={12} />
                        </a>
                      ) : <span className="muted">-</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {bookingOpen && (
        <AdminMemberBooking
          member={m}
          onClose={() => setBookingOpen(false)}
          onDone={(text) => { setBookingOpen(false); toast.ok('Réservation créée', text); load(); }}
        />
      )}
      <SubGiftEmailModal
        preview={subEmailPreview}
        busy={subBusy}
        onConfirm={notifySub}
        onClose={() => setSubEmailPreview(null)}
      />
      <ForcePasswordChangeModal
        member={forcePwdOpen ? m : null}
        onClose={() => setForcePwdOpen(false)}
        onDone={load}
      />
    </div>
  );
}
