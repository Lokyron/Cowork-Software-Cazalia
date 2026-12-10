import { useEffect, useState, useCallback } from 'react';
import { api, msg } from '../api.js';
import DangerDelete from './DangerDelete.jsx';
import SubGiftEmailModal from './SubGiftEmailModal.jsx';
import PasswordInput from './PasswordInput.jsx';
import ReservationTimeline from './ReservationTimeline.jsx';
import { checkPassword, PASSWORD_MIN_LENGTH, PASSWORD_RULE } from '../password.js';
import { addMonthsStr, fmtDateTime } from '../time.js';

const SUB_TIERS = [
  { value: 'ESSENTIEL', label: 'Essentiel (12 j/mois Open Space)' },
  { value: 'CONFORT', label: 'Confort (Open Space illimité, −50 % salle)' },
  { value: 'PREMIUM', label: 'Premium (Tout illimité)' },
];
const TIER_NAMES = { NONE: 'Aucun', ESSENTIEL: 'Essentiel', CONFORT: 'Confort', PREMIUM: 'Premium' };
const parisDateInputFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
const frDateFmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric' });
const toParisDateInput = (iso) => (iso ? parisDateInputFmt.format(new Date(iso)) : '');
const todayParisStr = () => parisDateInputFmt.format(new Date());

export default function MemberDetail({ memberId, onClose, onChanged, onBook }) {
  const [data, setData] = useState(null); // { member }
  const [info, setInfo] = useState(null); // formulaire infos
  const [subForm, setSubForm] = useState({ tier: 'ESSENTIEL', limited: false, expires_at: '', note: '' });
  const [subBusy, setSubBusy] = useState(false);
  const [subEmailPreview, setSubEmailPreview] = useState(null);
  const [pwd, setPwd] = useState('');
  const [resetLink, setResetLink] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const load = useCallback(async () => {
    const r = await api.get(`/admin/members/${memberId}`);
    setData(r);
    setInfo({
      first_name: r.member.first_name || '',
      last_name: r.member.last_name || '',
      email: r.member.email || '',
      phone: r.member.phone || '',
      role: r.member.role || 'member',
    });
    const isAdminSub = r.member.subscription_source === 'admin' && r.member.subscription_status === 'active';
    setSubForm({
      tier: isAdminSub && r.member.subscription_tier !== 'NONE' ? r.member.subscription_tier : 'ESSENTIEL',
      limited: isAdminSub && !!r.member.current_period_end,
      expires_at: isAdminSub && r.member.current_period_end ? toParisDateInput(r.member.current_period_end) : addMonthsStr(todayParisStr(), 1),
      note: r.member.subscription_admin_note || '',
    });
  }, [memberId]);
  useEffect(() => { load(); }, [load]);

  const flash = (type, text) => setFeedback({ type, text });
  const refresh = () => { load(); onChanged?.(); };

  const saveInfo = async (e) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await api.put(`/admin/users/${memberId}`, info);
      flash('ok', 'Informations mises à jour.');
      refresh();
    } catch (err) { flash('error', msg(err.code)); }
  };

  const setPassword = async () => {
    setFeedback(null);
    const faiblesse = checkPassword(pwd);
    if (faiblesse) return flash('error', faiblesse);
    try {
      await api.post(`/admin/users/${memberId}/password`, { new_password: pwd });
      setPwd('');
      flash('ok', 'Mot de passe défini. Le membre a été déconnecté.');
    } catch (err) { flash('error', msg(err.code)); }
  };

  const sendResetLink = async () => {
    setFeedback(null); setResetLink(null);
    try {
      const res = await api.post(`/admin/users/${memberId}/reset-link`);
      if (res.email_sent) flash('ok', `Email de réinitialisation envoyé à ${res.email}.`);
      else { setResetLink(res.reset_url); flash('ok', 'Lien généré (SMTP non configuré - à transmettre manuellement).'); }
    } catch (err) { flash('error', msg(err.code)); }
  };

  const markVerified = async () => {
    setFeedback(null);
    try {
      await api.post(`/admin/users/${memberId}/verify-email`);
      flash('ok', 'Adresse marquée comme vérifiée : le membre peut réserver.');
      refresh();
    } catch (err) { flash('error', msg(err.code)); }
  };

  const grantSub = async (e) => {
    e.preventDefault();
    setFeedback(null);
    setSubBusy(true);
    try {
      await api.put(`/admin/users/${memberId}/subscription`, {
        tier: subForm.tier,
        expires_at: subForm.limited ? subForm.expires_at : null,
        note: subForm.note || null,
      });
      flash('ok', 'Abonnement offert enregistré.');
      refresh();
    } catch (err) { flash('error', msg(err.code)); }
    setSubBusy(false);
  };

  const revokeSub = async () => {
    setFeedback(null);
    setSubBusy(true);
    try {
      await api.del(`/admin/users/${memberId}/subscription`);
      flash('ok', 'Abonnement offert retiré.');
      refresh();
    } catch (err) { flash('error', msg(err.code)); }
    setSubBusy(false);
  };

  const openSubEmailPreview = async () => {
    setFeedback(null);
    setSubBusy(true);
    try {
      const preview = await api.get(`/admin/users/${memberId}/subscription/preview`);
      setSubEmailPreview(preview);
    } catch (err) { flash('error', msg(err.code)); }
    setSubBusy(false);
  };

  const notifySub = async () => {
    setFeedback(null);
    setSubBusy(true);
    try {
      await api.post(`/admin/users/${memberId}/subscription/notify`);
      setSubEmailPreview(null);
      flash('ok', 'E-mail de confirmation envoyé au membre.');
    } catch (err) { flash('error', msg(err.code)); }
    setSubBusy(false);
  };

  if (!data) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()}><p className="muted">Chargement…</p></div>
      </div>
    );
  }

  const m = data.member;
  const setI = (k) => (e) => setInfo((f) => ({ ...f, [k]: e.target.value }));
  const subActive = m.subscription_status === 'active' || m.subscription_status === 'past_due';
  const isStripeSub = subActive && m.subscription_source === 'stripe';
  const isAdminSub = subActive && m.subscription_source === 'admin';

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(680px, 100%)' }}>
        <div className="flex-between" style={{ marginBottom: 6 }}>
          <h2 style={{ margin: 0 }}>{m.display_name} {m.role === 'admin' && <span className="badge grey">admin</span>}</h2>
          <button className="ghost" style={{ color: 'var(--ink)', border: '1px solid var(--line)' }} onClick={onClose}>✕</button>
        </div>
        <div className="flex-between" style={{ marginBottom: 16, gap: 12 }}>
          <p className="subtitle" style={{ margin: 0 }}>
            {m.email}{' '}
            {m.role !== 'admin' && (m.email_verified
              ? <span className="badge green">adresse vérifiée</span>
              : <span className="badge grey">adresse non vérifiée</span>)}
          </p>
          {onBook && <button className="small" onClick={() => onBook(m)}>＋ Réserver un créneau</button>}
        </div>

        {feedback && <div className={`alert ${feedback.type === 'ok' ? 'ok' : 'error'}`}>{feedback.text}</div>}

        {/* Informations */}
        <form onSubmit={saveInfo} className="card" style={{ background: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>
          <h2>Informations</h2>
          <div className="row">
            <div className="field"><label>Prénom</label><input value={info.first_name} onChange={setI('first_name')} required /></div>
            <div className="field"><label>Nom</label><input value={info.last_name} onChange={setI('last_name')} required /></div>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <div className="field"><label>Email</label><input type="email" value={info.email} onChange={setI('email')} required /></div>
            <div className="field"><label>Téléphone</label><input type="tel" value={info.phone} onChange={setI('phone')} required /></div>
            <div className="field" style={{ maxWidth: 150 }}>
              <label>Rôle</label>
              <select value={info.role} onChange={setI('role')}>
                <option value="member">Membre</option>
                <option value="admin">Administrateur</option>
              </select>
            </div>
          </div>
          <button type="submit" style={{ marginTop: 14 }}>Enregistrer les informations</button>
        </form>

        {/* Abonnement offert / forcé */}
        <div className="card" style={{ background: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>
          <div className="flex-between" style={{ marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Abonnement</h2>
            {isAdminSub && <span className="badge green">Offert ({TIER_NAMES[m.subscription_tier] || m.subscription_tier})</span>}
            {isStripeSub && <span className="badge grey">Stripe ({TIER_NAMES[m.subscription_tier] || m.subscription_tier})</span>}
            {!subActive && <span className="muted" style={{ fontSize: 13 }}>Aucun abonnement actif</span>}
          </div>

          {isStripeSub ? (
            <p className="muted" style={{ margin: 0 }}>
              Ce membre dispose d’un abonnement payant géré via Stripe
              {m.current_period_end ? ` (période jusqu’au ${frDateFmt.format(new Date(m.current_period_end))})` : ''}.
              Il ne peut pas être remplacé par un abonnement offert tant qu’il est actif.
            </p>
          ) : (
            <form onSubmit={grantSub}>
              {isAdminSub && (
                <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
                  Actuellement : <strong>{TIER_NAMES[m.subscription_tier] || m.subscription_tier}</strong>
                  {m.current_period_end
                    ? ` · échéance le ${frDateFmt.format(new Date(m.current_period_end))}`
                    : ' · sans limite de durée'}
                  {m.subscription_admin_note ? ` (${m.subscription_admin_note})` : ''}.
                </p>
              )}
              <div className="row">
                <div className="field">
                  <label>Formule à attribuer</label>
                  <select value={subForm.tier} onChange={(e) => setSubForm((f) => ({ ...f, tier: e.target.value }))}>
                    {SUB_TIERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </div>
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
              </div>
              {subForm.limited && (
                <div style={{ marginTop: 10 }}>
                  <div className="field">
                    <label>Date d’échéance (inclus jusqu’au soir)</label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="date"
                        required
                        min={todayParisStr()}
                        value={subForm.expires_at}
                        onChange={(e) => setSubForm((f) => ({ ...f, expires_at: e.target.value }))}
                        style={{ maxWidth: 190 }}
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
                </div>
              )}
              <div className="field" style={{ marginTop: 10 }}>
                <label>Note interne (optionnelle)</label>
                <input
                  type="text"
                  maxLength={200}
                  placeholder="Ex. Ami, gagnant concours, partenariat…"
                  value={subForm.note}
                  onChange={(e) => setSubForm((f) => ({ ...f, note: e.target.value }))}
                />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                <button type="submit" disabled={subBusy}>
                  {isAdminSub ? 'Mettre à jour l’abonnement offert' : 'Attribuer l’abonnement offert'}
                </button>
                {isAdminSub && (
                  <>
                    <button type="button" className="outline" onClick={openSubEmailPreview} disabled={subBusy}>
                      ✉︎ Prévisualiser &amp; envoyer l’e-mail
                    </button>
                    <button type="button" className="danger outline" onClick={revokeSub} disabled={subBusy}>
                      Retirer l’abonnement offert
                    </button>
                  </>
                )}
              </div>
            </form>
          )}
        </div>

        {/* Vérification de l'adresse : visible uniquement tant qu'elle n'est pas confirmée */}
        {m.role !== 'admin' && !m.email_verified && (
          <div className="card" style={{ background: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>
            <h2>Adresse e-mail</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Cette adresse n’a pas encore été confirmée : le membre ne peut pas réserver. Si le courrier de
              confirmation ne lui parvient pas, vous pouvez la valider vous-même après vous être assuré qu’elle est correcte.
            </p>
            <button className="outline" onClick={markVerified}>Marquer l’adresse comme vérifiée</button>
          </div>
        )}

        {/* Mot de passe */}
        <div className="card" style={{ background: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>
          <h2>Mot de passe</h2>
          <div className="field"><label>Définir un nouveau mot de passe</label>
            <PasswordInput placeholder={`≥ ${PASSWORD_MIN_LENGTH} caractères`} title={PASSWORD_RULE} value={pwd} onChange={(e) => setPwd(e.target.value)} />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={setPassword}>Définir</button>
            <button className="outline" onClick={sendResetLink}>✉︎ Lien reset</button>
          </div>
          {resetLink && (
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <input readOnly value={resetLink} style={{ fontSize: 12 }} onFocus={(e) => e.target.select()} />
              <button className="small outline" onClick={() => navigator.clipboard?.writeText(resetLink)}>Copier</button>
            </div>
          )}
        </div>

        {/* Historique des réservations */}
        <div className="card" style={{ background: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>
          <div className="flex-between" style={{ marginBottom: 10 }}>
            <h2 style={{ margin: 0 }}>Historique des réservations</h2>
            <span className="badge grey">{(data.reservations || []).length}</span>
          </div>
          {!(data.reservations || []).length ? (
            <p className="muted" style={{ margin: 0 }}>Aucune réservation enregistrée pour ce membre.</p>
          ) : (
            <div className="stack">
              {data.reservations.map((r) => (
                <div key={r.id} className="slot-row">
                  <div className="flex-between">
                    <div>
                      <span className="badge grey" style={{ fontFamily: 'ui-monospace, monospace' }}>{r.ref || `#${r.id}`}</span>
                      <strong style={{ marginLeft: 8 }}>{r.space_name}</strong>
                      <span className={`badge ${r.status === 'confirmed' ? 'green' : 'red'}`} style={{ marginLeft: 6 }}>
                        {r.status === 'confirmed' ? 'Confirmée' : 'Annulée'}
                      </span>
                    </div>
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      {fmtDateTime(r.start_at)} → {fmtDateTime(r.end_at)}
                    </span>
                  </div>
                  <ReservationTimeline events={r.events || []} />
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ marginTop: 14 }}>
          <DangerDelete
            title="Supprimer ce compte"
            warning={`Action définitive et irréversible. Le compte de ${m.display_name}, ses réservations et son historique seront supprimés.`}
            buttonLabel="Supprimer ce membre"
            onConfirm={async () => {
              await api.del(`/admin/users/${memberId}`, { confirm: 'SUPPRIMER' });
              onChanged?.();
              onClose?.();
            }}
          />
        </div>
        <SubGiftEmailModal
          preview={subEmailPreview}
          busy={subBusy}
          onConfirm={notifySub}
          onClose={() => setSubEmailPreview(null)}
        />
      </div>
    </div>
  );
}
