import { useEffect, useState, useCallback } from 'react';
import { api, msg } from '../api.js';
import DangerDelete from './DangerDelete.jsx';
import SubGiftEmailModal from './SubGiftEmailModal.jsx';
import ForcePasswordChangeModal from './ForcePasswordChangeModal.jsx';
import PasswordInput from './PasswordInput.jsx';
import ReservationTimeline from './ReservationTimeline.jsx';
import ActionButton, { useActionState } from './ActionButton.jsx';
import { useToast } from './Toast.jsx';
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
  const { toast } = useToast();
  const [data, setData] = useState(null); // { member }
  const [info, setInfo] = useState(null); // formulaire infos
  const [subForm, setSubForm] = useState({ tier: 'ESSENTIEL', limited: false, expires_at: '', note: '' });
  const [subBusy, setSubBusy] = useState(false);
  const [subEmailPreview, setSubEmailPreview] = useState(null);
  const [pwd, setPwd] = useState('');
  const [resetLink, setResetLink] = useState(null);
  const [forcePwdOpen, setForcePwdOpen] = useState(false);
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

  const refresh = () => { load(); onChanged?.(); };

  const saveInfo = async (e) => {
    e.preventDefault();
    try {
      await infoAct.run(async () => {
        await api.put(`/admin/users/${memberId}`, info);
        toast.ok('Informations mises à jour');
        refresh();
      });
    } catch (err) { toast.error('Mise à jour impossible', msg(err.code)); }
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
      refresh();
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
        refresh();
      });
    } catch (err) { toast.error('Erreur', msg(err.code)); }
    setSubBusy(false);
  };

  const revokeSub = async () => {
    setSubBusy(true);
    try {
      await api.del(`/admin/users/${memberId}/subscription`);
      toast.ok('Abonnement offert retiré');
      refresh();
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
      refresh();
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
      onChanged?.();
      onClose?.();
    } catch (err) {
      toast.error('Suppression impossible', err.message || msg(err.code));
      setDeletionBusy(false);
    }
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
              : <span className="badge grey">adresse non vérifiée</span>)}{' '}
            {m.client_type === 'company' ? (
              <span className="badge" style={{ background: 'rgba(37, 52, 65, 0.12)', color: 'var(--ink)' }}>
                Professionnel / Société
                {m.company_name ? ` · ${m.company_name}` : ''}
                {m.siren ? ` (${m.siren})` : ''}
              </span>
            ) : (
              <span className="badge grey">Particulier</span>
            )}
          </p>
          {onBook && <button className="small" onClick={() => onBook(m)}>＋ Réserver un créneau</button>}
        </div>

        {m.deletion_requested_at && (
          <div className="alert error" style={{ marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <strong>Suppression de compte demandée :</strong> le {fmtDateTime(m.deletion_requested_at)}.
              {m.deletion_scheduled_at ? ` Suppression automatique prévue le ${fmtDateTime(m.deletion_scheduled_at)}.` : ''}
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
          <div className="row" style={{ marginTop: 12 }}>
            <div className="field" style={{ maxWidth: 240 }}>
              <label>Statut client</label>
              <select value={info.client_type} onChange={setI('client_type')}>
                <option value="individual">Particulier</option>
                <option value="company">Professionnel / Société</option>
              </select>
            </div>
            <div className="field">
              <label>Adresse de facturation</label>
              <input value={info.billing_address} onChange={setI('billing_address')} placeholder="10 rue Exemple, 34000 Montpellier" />
            </div>
          </div>
          {info.client_type === 'company' && (
            <div className="row" style={{ marginTop: 12 }}>
              <div className="field">
                <label>Raison sociale</label>
                <input value={info.company_name} onChange={setI('company_name')} placeholder="Nom de la société" />
              </div>
              <div className="field">
                <label>SIREN / SIRET</label>
                <input value={info.siren} onChange={setI('siren')} placeholder="9 ou 14 chiffres" inputMode="numeric" maxLength={18} />
              </div>
              <div className="field">
                <label>N° TVA intracommunautaire</label>
                <input value={info.vat_number} onChange={setI('vat_number')} placeholder="FR..." />
              </div>
            </div>
          )}
          <ActionButton type="submit" actionState={infoAct.state} successLabel="Enregistré !" style={{ marginTop: 14 }}>
            Enregistrer les informations
          </ActionButton>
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

        {/* Vérification de l'adresse : visible uniquement tant qu'elle n'est pas confirmée */}
        {m.role !== 'admin' && !m.email_verified && (
          <div className="card" style={{ background: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>
            <h2>Adresse e-mail</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Cette adresse n’a pas encore été confirmée : le membre ne peut pas réserver. Si le courrier de
              confirmation ne lui parvient pas, vous pouvez la valider vous-même après vous être assuré qu’elle est correcte.
            </p>
            <ActionButton className="outline" onClick={markVerified} successLabel="Vérifiée !">
              Marquer l’adresse comme vérifiée
            </ActionButton>
          </div>
        )}

        {/* Mot de passe */}
        <div className="card" style={{ background: 'rgba(255,255,255,0.5)', marginBottom: 14 }}>
          <h2>Mot de passe</h2>
          <div className="field"><label>Définir un nouveau mot de passe</label>
            <PasswordInput placeholder={`≥ ${PASSWORD_MIN_LENGTH} caractères`} title={PASSWORD_RULE} value={pwd} onChange={(e) => setPwd(e.target.value)} />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <ActionButton onClick={setPassword} successLabel="Défini !">Définir</ActionButton>
            <ActionButton className="outline" onClick={sendResetLink} loadingLabel="Envoi…" successLabel="Envoyé !">✉︎ Lien reset</ActionButton>
            <button type="button" className="outline" onClick={() => setForcePwdOpen(true)}>
              Forcer le changement de mot de passe
            </button>
          </div>
          {resetLink && (
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <input readOnly value={resetLink} style={{ fontSize: 12 }} onFocus={(e) => e.target.select()} />
              <button className="small outline" onClick={() => { navigator.clipboard?.writeText(resetLink); toast.ok('Lien copié'); }}>Copier</button>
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
        <ForcePasswordChangeModal
          member={forcePwdOpen ? m : null}
          onClose={() => setForcePwdOpen(false)}
          onDone={refresh}
        />
      </div>
    </div>
  );
}
