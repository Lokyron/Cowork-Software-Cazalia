import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import DangerDelete from '../components/DangerDelete.jsx';
import SubGiftEmailModal from '../components/SubGiftEmailModal.jsx';
import ForcePasswordChangeModal from '../components/ForcePasswordChangeModal.jsx';
import PasswordInput from '../components/PasswordInput.jsx';
import AdminMemberBooking from '../components/AdminMemberBooking.jsx';
import ReservationDetail from '../components/ReservationDetail.jsx';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import { checkPassword, PASSWORD_MIN_LENGTH, PASSWORD_RULE } from '../password.js';
import { addMonthsStr, fmtDateTime } from '../time.js';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCopy,
  IconExternalLink,
  IconKey,
  IconMail,
  IconPlus,
  IconWifi,
} from '../components/Icons.jsx';
import './mobile-admin.css';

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

export default function MobileMemberDetail() {
  const { toast } = useToast();
  const { id } = useParams();
  const memberId = Number(id);
  const navigate = useNavigate();

  const [data, setData] = useState(null);
  const [tab, setTab] = useState('overview'); // 'overview' | 'reservations' | 'subscription' | 'info'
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
  const [selectedResa, setSelectedResa] = useState(null);
  const [deletionBusy, setDeletionBusy] = useState(false); // { reservation, events }
  const infoAct = useActionState();
  const subAct = useActionState();

  const load = useCallback(async () => {
    try {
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
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    }
  }, [memberId, toast]);

  useEffect(() => { load(); }, [load]);

  const openResaDetail = async (resaId) => {
    try {
      const r = await api.get(`/admin/reservations/${resaId}/events`);
      setSelectedResa(r);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    }
  };

  const saveInfo = async (e) => {
    e.preventDefault();
    try {
      await infoAct.run(async () => {
        await api.put(`/admin/users/${memberId}`, info);
        toast.ok('Informations mises à jour');
        load();
      });
    } catch (err) {
      toast.error('Mise à jour impossible', msg(err.code));
    }
  };

  const saveNote = async () => {
    try {
      await api.patch(`/admin/users/${memberId}/note`, { note: crmNote });
      toast.ok('Note interne enregistrée');
      load();
    } catch (err) {
      toast.error('Enregistrement impossible', msg(err.code));
      throw err;
    }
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
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    }
  };

  const sendResetLink = async () => {
    setResetLink(null);
    try {
      const res = await api.post(`/admin/users/${memberId}/reset-link`);
      if (res.email_sent) {
        toast.ok('Lien de réinitialisation envoyé', `Envoyé à ${res.email}.`);
      } else {
        setResetLink(res.reset_url);
        toast.ok('Lien généré', 'SMTP non configuré — à transmettre manuellement.');
      }
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code));
      throw err;
    }
  };

  const markVerified = async () => {
    try {
      await api.post(`/admin/users/${memberId}/verify-email`);
      toast.ok('Adresse vérifiée', 'Le membre peut désormais réserver.');
      load();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    }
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
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    }
    setSubBusy(false);
  };

  const revokeSub = async () => {
    setSubBusy(true);
    try {
      await api.del(`/admin/users/${memberId}/subscription`);
      toast.ok('Abonnement offert retiré');
      load();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setSubBusy(false);
    }
  };

  const openSubEmailPreview = async () => {
    setSubBusy(true);
    try {
      const preview = await api.get(`/admin/users/${memberId}/subscription/preview`);
      setSubEmailPreview(preview);
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setSubBusy(false);
    }
  };

  const notifySub = async () => {
    setSubBusy(true);
    try {
      await api.post(`/admin/users/${memberId}/subscription/notify`);
      setSubEmailPreview(null);
      toast.ok('E-mail envoyé', 'Confirmation envoyée au membre.');
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code));
    }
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
      <div className="ma-root">
        <div className="ma-card ma-empty">Chargement de la fiche membre…</div>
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

  return (
    <div className="ma-root">
      {/* Top Bar */}
      <div className="ma-header">
        <div className="ma-header-left">
          <button type="button" className="ma-back-btn" onClick={() => navigate('/admin/membres')} aria-label="Retour aux membres">
            <IconArrowLeft size={16} />
          </button>
          <div style={{ minWidth: 0 }}>
            <div className="ma-kicker">Fiche membre</div>
            <h1 className="ma-title">{m.display_name}</h1>
          </div>
        </div>
      </div>

      {/* Alert Banners */}
      {m.deletion_requested_at && (
        <div className="ma-alert danger" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <IconAlertTriangle size={16} style={{ marginTop: 2, flexShrink: 0 }} />
            <span>
              <strong>Suppression de compte demandée :</strong> le {fmtDateTime(m.deletion_requested_at)}.
              {m.deletion_scheduled_at ? ` Suppression automatique prévue le ${fmtDateTime(m.deletion_scheduled_at)}.` : ''}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ma-btn outline sm"
              disabled={deletionBusy}
              onClick={cancelDeletionRequest}
            >
              Annuler la demande / Réactiver le compte
            </button>
            <button
              type="button"
              className="ma-btn danger sm"
              disabled={deletionBusy}
              onClick={deleteMemberNow}
            >
              Supprimer définitivement
            </button>
          </div>
        </div>
      )}

      {m.role !== 'admin' && !m.email_verified && (
        <div className="ma-alert warn">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <IconAlertTriangle size={16} style={{ marginTop: 2 }} />
            <span><strong>E-mail non confirmé :</strong> ce membre ne peut pas encore réserver en ligne.</span>
          </div>
          <ActionButton className="ma-btn outline sm" onClick={markVerified} successLabel="Vérifiée !">
            Marquer l’adresse comme vérifiée
          </ActionButton>
        </div>
      )}

      {m.subscription_status === 'past_due' && (
        <div className="ma-alert danger">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <IconAlertTriangle size={16} style={{ marginTop: 2 }} />
            <span><strong>Incident de paiement Stripe :</strong> la dernière échéance d’abonnement a échoué.</span>
          </div>
        </div>
      )}

      {/* Header Identity Card */}
      <div className="ma-card" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="ma-avatar lg" style={{ background: avatarColor(m.id) }}>
            {getInitials(m)}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--ma-navy)' }}>{m.display_name}</div>
            <div style={{ fontSize: 12, color: 'var(--ma-muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.email}</div>
            {m.phone && <div style={{ fontSize: 12, color: 'var(--ma-muted)' }}>{m.phone}</div>}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
          {m.role === 'admin' && <span className="ma-badge navy">Administrateur</span>}
          {m.role !== 'admin' && (
            m.email_verified
              ? <span className="ma-badge green">E-mail vérifié</span>
              : <span className="ma-badge red">E-mail non vérifié</span>
          )}
          {m.client_type === 'company' ? (
            <span className="ma-badge navy">
              Professionnel / Société
              {m.company_name ? ` · ${m.company_name}` : ''}
              {m.siren ? ` (${m.siren})` : ''}
            </span>
          ) : (
            <span className="ma-badge grey">Particulier</span>
          )}
          {subActive ? (
            <span className={`ma-badge ${m.subscription_status === 'past_due' ? 'red' : 'olive'}`}>
              {TIER_NAMES[m.subscription_tier] || m.subscription_tier} · {isAdminSub ? 'Offert' : 'Stripe'}
            </span>
          ) : (
            <span className="ma-badge grey">À la carte</span>
          )}
          {m.totp_enabled && <span className="ma-badge navy">2FA active</span>}
          <span className={`ma-badge ${m.notify_marketing ? 'green' : 'grey'}`}>
            {m.notify_marketing ? 'Newsletter : Oui' : 'Newsletter : Non'}
          </span>
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          <button type="button" className="ma-btn accent sm" style={{ flex: 1 }} onClick={() => setBookingOpen(true)}>
            <IconPlus size={14} /> Réserver pour lui
          </button>
          <ActionButton className="ma-btn outline sm" onClick={sendResetLink} loadingLabel="Envoi…" successLabel="Envoyé !">
            <IconMail size={14} /> Lien MDP
          </ActionButton>
          <button type="button" className="ma-btn outline sm" style={{ width: '100%' }} onClick={() => setForcePwdOpen(true)}>
            Forcer le changement de mot de passe
          </button>
        </div>

        {resetLink && (
          <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
            <input
              readOnly
              value={resetLink}
              onFocus={(e) => e.target.select()}
              style={{
                flex: 1,
                fontSize: 12,
                padding: '7px 10px',
                borderRadius: 10,
                border: '1px solid var(--ma-line-strong)',
                background: 'var(--ma-surface-soft)',
              }}
            />
            <button
              type="button"
              className="ma-btn outline sm"
              onClick={() => { navigator.clipboard?.writeText(resetLink); toast.ok('Lien copié'); }}
            >
              <IconCopy size={13} />
            </button>
          </div>
        )}
      </div>

      {/* 4 Mobile Tabs */}
      <div className="ma-chips-scroll" role="tablist">
        {[
          { id: 'overview', label: 'Aperçu' },
          { id: 'reservations', label: `Réservations (${reservations.length})` },
          { id: 'subscription', label: 'Abonnement' },
          { id: 'info', label: 'Infos & Sécurité' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`ma-chip ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1 : APERÇU */}
      {tab === 'overview' && (
        <div>
          <div className="ma-kpi-grid" style={{ marginBottom: 10 }}>
            <div className="ma-kpi-card">
              <div className="ma-kpi-top">Réservations</div>
              <div className="ma-kpi-val">{reservations.length}</div>
              <div className="ma-kpi-sub">{nextResa ? `Proch. ${fmtDateTime(nextResa.start_at)}` : 'Aucune à venir'}</div>
            </div>
            <div className="ma-kpi-card">
              <div className="ma-kpi-top">Total encaissé</div>
              <div className="ma-kpi-val">{fmtEuros(totalSpentCents)}</div>
              <div className="ma-kpi-sub">{payments.length} transaction(s)</div>
            </div>
            <div className="ma-kpi-card">
              <div className="ma-kpi-top">Abonnement</div>
              <div className="ma-kpi-val" style={{ fontSize: 16 }}>
                {subActive ? (TIER_NAMES[m.subscription_tier] || m.subscription_tier) : 'Aucun'}
              </div>
              <div className="ma-kpi-sub">{isStripeSub ? 'Stripe' : isAdminSub ? 'Offert' : 'À la carte'}</div>
            </div>
            <div className="ma-kpi-card">
              <div className="ma-kpi-top">Quota Open Space</div>
              <div className="ma-kpi-val" style={{ fontSize: 16 }}>
                {subActive && m.subscription_tier === 'ESSENTIEL'
                  ? `${m.open_space_quota_used} / ${ESSENTIEL_QUOTA_DAYS} j`
                  : (subActive ? 'Illimité' : 'À la carte')}
              </div>
              <div className="ma-kpi-sub">{subActive && m.subscription_tier === 'ESSENTIEL' ? 'Période en cours' : 'Selon formule'}</div>
            </div>
          </div>

          <div className="ma-card">
            <div className="ma-field" style={{ marginBottom: 8 }}>
              <label>Mémo interne (CRM)</label>
              <textarea
                rows={3}
                maxLength={500}
                value={crmNote}
                onChange={(e) => setCrmNote(e.target.value)}
                placeholder="Préférences, contexte entreprise, partenariat…"
              />
            </div>
            <ActionButton className="ma-btn sm block" onClick={saveNote} successLabel="Note enregistrée !">
              Enregistrer la note
            </ActionButton>
          </div>

          <div className="ma-card">
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ma-navy)', marginBottom: 6 }}>Compte &amp; coordonnées</div>
            <div className="ma-kv">
              <span className="ma-kv-label">Membre depuis</span>
              <span className="ma-kv-val">{frDateFmt.format(new Date(m.created_at))}</span>
            </div>
            <div className="ma-kv">
              <span className="ma-kv-label">Statut client</span>
              <span className="ma-kv-val">{m.client_type === 'company' ? 'Professionnel / Société' : 'Particulier'}</span>
            </div>
            {m.client_type === 'company' && m.company_name && (
              <div className="ma-kv">
                <span className="ma-kv-label">Raison sociale</span>
                <span className="ma-kv-val">{m.company_name}</span>
              </div>
            )}
            {m.client_type === 'company' && m.siren && (
              <div className="ma-kv">
                <span className="ma-kv-label">SIREN / SIRET</span>
                <span className="ma-kv-val ma-mono">{m.siren}</span>
              </div>
            )}
            {m.client_type === 'company' && m.vat_number && (
              <div className="ma-kv">
                <span className="ma-kv-label">N° TVA</span>
                <span className="ma-kv-val ma-mono">{m.vat_number}</span>
              </div>
            )}
            <div className="ma-kv">
              <span className="ma-kv-label">Facturation</span>
              <span className="ma-kv-val">{m.billing_address || 'Non renseignée'}</span>
            </div>
            <div className="ma-kv">
              <span className="ma-kv-label">Double auth (2FA)</span>
              <span className="ma-kv-val">{m.totp_enabled ? 'Activée' : 'Désactivée'}</span>
            </div>
            {m.discovery_source && (
              <div className="ma-kv">
                <span className="ma-kv-label">Connu via</span>
                <span className="ma-kv-val">{m.discovery_source}</span>
              </div>
            )}
          </div>

          {payments.length > 0 && (
            <div className="ma-card">
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ma-navy)', marginBottom: 6 }}>
                Paiements récents ({payments.length})
              </div>
              {payments.slice(0, 5).map((p) => (
                <div key={p.id} className="ma-kv">
                  <div>
                    <div style={{ fontWeight: 600, color: 'var(--ma-navy)', fontSize: 12.5 }}>
                      <span className="ma-mono">{p.ref || `#${p.id}`}</span> · {p.space_name || 'Espace'}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ma-muted)' }}>
                      {fmtDateTime(p.start_at)} · {p.payment_method || 'Stripe'}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontWeight: 700, fontSize: 12.5 }}>{fmtEuros(p.paid_cents)}</div>
                    {p.receipt_url && (
                      <a href={p.receipt_url} target="_blank" rel="noreferrer" style={{ fontSize: 11, color: 'var(--ma-accent)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        Reçu <IconExternalLink size={11} />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2 : RÉSERVATIONS */}
      {tab === 'reservations' && (
        <div>
          <div className="ma-chips-scroll">
            {[
              { id: 'all', label: `Toutes (${reservations.length})` },
              { id: 'confirmed', label: 'Confirmées' },
              { id: 'canceled', label: 'Annulées' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                className={`ma-chip ${resaFilter === p.id ? 'active' : ''}`}
                onClick={() => setResaFilter(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>

          {filteredResas.length === 0 ? (
            <div className="ma-card ma-empty">Aucune réservation dans cette catégorie.</div>
          ) : (
            filteredResas.map((r) => (
              <div
                key={r.id}
                className="ma-arrival-card"
                onClick={() => openResaDetail(r.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openResaDetail(r.id); }}
              >
                <div className="ma-arrival-top">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="ma-badge grey ma-mono">{r.ref || `#${r.id}`}</span>
                    <strong style={{ fontSize: 13.5, color: 'var(--ma-navy)' }}>{r.space_name}</strong>
                  </div>
                  <span className={`ma-badge ${r.status === 'confirmed' ? 'green' : 'red'}`}>
                    {r.status === 'confirmed' ? 'Confirmée' : 'Annulée'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--ma-muted)' }}>
                  {fmtDateTime(r.start_at)} → {fmtDateTime(r.end_at)}
                </div>
                {(r.access_pin || r.voucher_code) && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {r.access_pin && (
                      <span className="ma-badge navy ma-mono"><IconKey size={11} /> {r.access_pin}</span>
                    )}
                    {r.voucher_code && (
                      <span className="ma-badge olive ma-mono"><IconWifi size={11} /> {r.voucher_code}</span>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3 : ABONNEMENT */}
      {tab === 'subscription' && (
        <div className="ma-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <strong style={{ fontSize: 14, color: 'var(--ma-navy)' }}>Gestion de l’abonnement</strong>
            {isAdminSub && <span className="ma-badge green">Offert ({TIER_NAMES[m.subscription_tier] || m.subscription_tier})</span>}
            {isStripeSub && <span className="ma-badge grey">Stripe ({TIER_NAMES[m.subscription_tier] || m.subscription_tier})</span>}
            {!subActive && <span className="ma-badge grey">Aucun</span>}
          </div>

          {isStripeSub ? (
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ma-muted)', lineHeight: 1.5 }}>
              Ce membre dispose d’un abonnement payant géré via Stripe
              {m.current_period_end ? ` (période jusqu’au ${frDateFmt.format(new Date(m.current_period_end))})` : ''}.
              {m.subscription_cancel_at_period_end ? ' Résiliation programmée en fin de période.' : ''}
              {' '}Il ne peut pas être remplacé par un abonnement offert tant qu’il est actif.
            </p>
          ) : (
            <form onSubmit={grantSub}>
              <div className="ma-tier-grid">
                {SUB_TIERS.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    className={`ma-tier-opt ${subForm.tier === t.value ? 'selected' : ''}`}
                    onClick={() => setSubForm((f) => ({ ...f, tier: t.value }))}
                  >
                    <strong>{t.title}</strong>
                    <span>{t.desc}</span>
                  </button>
                ))}
              </div>

              <div className="ma-field">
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
                <div className="ma-field">
                  <label>Date d’échéance (inclus jusqu’au soir)</label>
                  <input
                    type="date"
                    required
                    min={todayParisStr()}
                    value={subForm.expires_at}
                    onChange={(e) => setSubForm((f) => ({ ...f, expires_at: e.target.value }))}
                  />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                    {[1, 3, 6, 12].map((months) => (
                      <button
                        key={months}
                        type="button"
                        className="ma-btn outline sm"
                        onClick={() => setSubForm((f) => ({ ...f, expires_at: addMonthsStr(todayParisStr(), months) }))}
                      >
                        +{months === 12 ? '1 an' : `${months} mois`}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="ma-field">
                <label>Note interne (optionnelle)</label>
                <input
                  type="text"
                  maxLength={200}
                  placeholder="Ex. Ami, gagnant concours, partenariat…"
                  value={subForm.note}
                  onChange={(e) => setSubForm((f) => ({ ...f, note: e.target.value }))}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
                <ActionButton type="submit" className="ma-btn block" actionState={subAct.state} disabled={subBusy} successLabel="Enregistré !">
                  {isAdminSub ? 'Mettre à jour l’abonnement offert' : 'Attribuer l’abonnement offert'}
                </ActionButton>
                {isAdminSub && (
                  <>
                    <ActionButton className="ma-btn outline block" onClick={openSubEmailPreview} disabled={subBusy} loadingLabel="Chargement…" successLabel="Prêt">
                      <IconMail size={14} /> Prévisualiser &amp; envoyer l’e-mail
                    </ActionButton>
                    <ActionButton className="ma-btn danger block" onClick={revokeSub} disabled={subBusy} loadingLabel="Retrait…" successLabel="Retiré">
                      Retirer l’abonnement offert
                    </ActionButton>
                  </>
                )}
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 4 : INFOS & SÉCURITÉ */}
      {tab === 'info' && info && (
        <div>
          <form onSubmit={saveInfo} className="ma-card">
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ma-navy)', marginBottom: 10 }}>Informations personnelles</div>
            <div className="ma-row-2">
              <div className="ma-field"><label>Prénom</label><input value={info.first_name} onChange={setI('first_name')} required /></div>
              <div className="ma-field"><label>Nom</label><input value={info.last_name} onChange={setI('last_name')} required /></div>
            </div>
            <div className="ma-field"><label>E-mail</label><input type="email" value={info.email} onChange={setI('email')} required /></div>
            <div className="ma-field"><label>Téléphone</label><input type="tel" value={info.phone} onChange={setI('phone')} required /></div>
            <div className="ma-field">
              <label>Statut client</label>
              <select value={info.client_type} onChange={setI('client_type')}>
                <option value="individual">Particulier</option>
                <option value="company">Professionnel / Société</option>
              </select>
            </div>
            {info.client_type === 'company' && (
              <>
                <div className="ma-field">
                  <label>Raison sociale</label>
                  <input value={info.company_name} onChange={setI('company_name')} placeholder="Nom de la société" />
                </div>
                <div className="ma-row-2">
                  <div className="ma-field">
                    <label>SIREN / SIRET</label>
                    <input value={info.siren} onChange={setI('siren')} placeholder="9 ou 14 chiffres" inputMode="numeric" maxLength={18} />
                  </div>
                  <div className="ma-field">
                    <label>N° TVA intracommunautaire</label>
                    <input value={info.vat_number} onChange={setI('vat_number')} placeholder="FR..." />
                  </div>
                </div>
              </>
            )}
            <div className="ma-field">
              <label>Adresse de facturation</label>
              <textarea rows={2} value={info.billing_address} onChange={setI('billing_address')} placeholder="10 rue Exemple, 34000 Montpellier" />
            </div>
            <div className="ma-field">
              <label>Rôle sur la plateforme</label>
              <select value={info.role} onChange={setI('role')}>
                <option value="member">Membre</option>
                <option value="admin">Administrateur</option>
              </select>
            </div>
            <div style={{ borderTop: '1px solid var(--ma-line)', paddingTop: 10, marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ma-navy)', marginBottom: 8 }}>Préférences d’e-mails</div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, marginBottom: 8 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={!!info.notify_booking} onChange={setIBool('notify_booking')} />
                E-mails liés aux réservations
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={!!info.notify_marketing} onChange={setIBool('notify_marketing')} />
                Newsletter Cazalia
              </label>
            </div>
            <ActionButton type="submit" className="ma-btn block" actionState={infoAct.state} successLabel="Enregistré !">
              Enregistrer les informations
            </ActionButton>
          </form>

          {m.role !== 'admin' && !m.email_verified && (
            <div className="ma-card">
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ma-navy)', marginBottom: 6 }}>Vérification d’e-mail</div>
              <p style={{ fontSize: 12.5, color: 'var(--ma-muted)', marginTop: 0 }}>
                Cette adresse n’a pas encore été confirmée : le membre ne peut pas réserver.
              </p>
              <ActionButton className="ma-btn outline block" onClick={markVerified} successLabel="Vérifiée !">
                Marquer l’adresse comme vérifiée
              </ActionButton>
            </div>
          )}

          <div className="ma-card">
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ma-navy)', marginBottom: 10 }}>Mot de passe</div>
            <div className="ma-field">
              <label>Définir un nouveau mot de passe</label>
              <PasswordInput
                placeholder={`≥ ${PASSWORD_MIN_LENGTH} caractères`}
                title={PASSWORD_RULE}
                value={pwd}
                onChange={(e) => setPwd(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <ActionButton className="ma-btn sm" style={{ flex: 1 }} onClick={setPassword} successLabel="Défini !">
                Définir
              </ActionButton>
              <ActionButton className="ma-btn outline sm" style={{ flex: 1 }} onClick={sendResetLink} loadingLabel="Envoi…" successLabel="Envoyé !">
                <IconMail size={14} /> Lien reset
              </ActionButton>
              <button type="button" className="ma-btn outline sm" style={{ width: '100%' }} onClick={() => setForcePwdOpen(true)}>
                Forcer le changement de mot de passe
              </button>
            </div>
          </div>

          <div style={{ marginTop: 10 }}>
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

      {bookingOpen && (
        <AdminMemberBooking
          member={m}
          onClose={() => setBookingOpen(false)}
          onDone={(text) => { setBookingOpen(false); toast.ok('Réservation créée', text); load(); }}
        />
      )}

      {selectedResa && (
        <ReservationDetail
          reservation={selectedResa.reservation}
          events={selectedResa.events}
          onClose={() => setSelectedResa(null)}
          onChanged={(opts) => {
            load();
            if (opts?.keepOpen && selectedResa?.reservation?.id) {
              openResaDetail(selectedResa.reservation.id);
            }
          }}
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
