import { useState } from 'react';
import { api, msg } from '../api.js';
import { fmtDateTime, parisDateKey, parisTimeHM, parisLocalToUtcIso } from '../time.js';
import TimeSelect from './TimeSelect.jsx';
import DatePicker from './DatePicker.jsx';
import { formuleOf } from '../datePickerCore.js';
import VoucherBlock from './VoucherBlock.jsx';
import AccessPinBlock from './AccessPinBlock.jsx';
import ReservationTimeline from './ReservationTimeline.jsx';
import { useToast } from './Toast.jsx';
import ActionButton from './ActionButton.jsx';

// Panneau (modale) de détail d'une réservation côté admin.
// onChanged(reload) est appelé après chaque action réussie ; onClose ferme.
// Si `events` est fourni (depuis l'Historique), affiche un sélecteur « Détails & codes » / « Historique ».
export default function ReservationDetail({ reservation, events = null, initialTab = 'detail', onClose, onChanged }) {
  const { toast } = useToast();
  const [currentRes, setCurrentRes] = useState(reservation);
  const [tab, setTab] = useState(initialTab);
  const r = currentRes;
  const eur = (cents) => ((Number(cents) || 0) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
  const PAY_LABEL = { paid: 'Payé en ligne', free: 'Gratuit / hors ligne', refunded: 'Remboursé', partially_refunded: 'Partiellement remboursé' };
  const [note, setNote] = useState(r.note || '');
  const [date, setDate] = useState(parisDateKey(r.start_at));
  const [start, setStart] = useState(parisTimeHM(r.start_at));
  const [end, setEnd] = useState(parisTimeHM(r.end_at));
  const [accessPin, setAccessPin] = useState(r.access_pin || '');
  const [voucherCode, setVoucherCode] = useState(r.voucher_code || '');
  const [preview, setPreview] = useState(null);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);

  const notifySuffix = (res) => {
    if (!notify) return '';
    if (res?.notify?.sent) return ' Email envoyé au membre.';
    return ' (Email non envoyé - SMTP non configuré.)';
  };

  const saveNote = async () => {
    setBusy(true);
    try {
      const out = await api.patch(`/admin/reservations/${r.id}`, { note, notify });
      toast.ok('Note enregistrée', notifySuffix(out).trim());
      onChanged?.();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const move = async () => {
    setBusy(true);
    try {
      const start_at = parisLocalToUtcIso(date, start);
      const end_at = parisLocalToUtcIso(date, end);
      const out = await api.patch(`/admin/reservations/${r.id}`, { start_at, end_at, notify });
      toast.ok('Réservation déplacée', notifySuffix(out).trim());
      onChanged?.();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!window.confirm('Annuler cette réservation ? Elle restera visible comme annulée dans le planning et l’historique, le créneau sera libéré et les codes d’accès révoqués.')) return;
    setBusy(true);
    try {
      const out = await api.post(`/admin/reservations/${r.id}/cancel`, { notify });
      toast.ok('Réservation annulée', notifySuffix(out).trim());
      onChanged?.();
      onClose?.();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm('Supprimer définitivement cette réservation ? Elle disparaîtra totalement du planning et de l’historique (action rare, préférer « Annuler »).')) return;
    setBusy(true);
    try {
      await api.del(`/admin/reservations/${r.id}`);
      toast.ok('Réservation supprimée');
      onChanged?.();
      onClose?.();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const qualifyRefund = async (resolution) => {
    setBusy(true);
    try {
      const out = await api.post(`/admin/reservations/${r.id}/refund-resolution`, { resolution });
      if (out.reservation) setCurrentRes(out.reservation);
      toast.ok(
        'Remboursement qualifié',
        resolution === 'cancelled'
          ? 'Réservation marquée comme annulée et remboursée.'
          : 'Remboursement qualifié en geste commercial (réservation maintenue confirmée).',
      );
      onChanged?.({ keepOpen: true });
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const regenerateCodes = async () => {
    setBusy(true);
    try {
      const out = await api.post(`/admin/reservations/${r.id}/codes/regenerate`, {});
      if (out.reservation) setCurrentRes(out.reservation);
      if (out.access_pin != null) setAccessPin(out.access_pin);
      if (out.voucher_code != null) setVoucherCode(out.voucher_code);
      setPreview(null);
      const ok = Boolean(out.access_pin && out.voucher_code);
      if (ok) {
        toast.ok('Codes régénérés', 'Prévisualisez l’e-mail avant d’envoyer.');
      } else {
        toast.warn('Régénération partielle', 'Complétez manuellement ci-dessous.');
      }
      onChanged?.({ keepOpen: true });
    } catch (err) {
      toast.error('Erreur', msg(err.code, err.serverMessage));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const previewEmail = async () => {
    setBusy(true);
    try {
      const out = await api.post(`/admin/reservations/${r.id}/codes/preview`, {
        access_pin: accessPin,
        voucher_code: voucherCode,
      });
      setPreview(out);
    } catch (err) {
      toast.error('Erreur', msg(err.code, err.serverMessage));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const saveAndSendCodes = async () => {
    setBusy(true);
    try {
      const out = await api.post(`/admin/reservations/${r.id}/codes/send`, {
        access_pin: accessPin,
        voucher_code: voucherCode,
      });
      if (out.reservation) setCurrentRes(out.reservation);
      if (out.email?.sent) {
        toast.ok('Codes enregistrés et envoyés', 'L’e-mail de confirmation a été envoyé au membre.');
      } else {
        toast.warn('Codes enregistrés', 'L’e-mail n’a pas pu être envoyé (vérifiez la configuration SMTP).');
      }
      onChanged?.({ keepOpen: true });
    } catch (err) {
      toast.error('Erreur', msg(err.code, err.serverMessage));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const codesMissing = r.status === 'confirmed' && (!accessPin.trim() || !voucherCode.trim());

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <h2 style={{ margin: 0 }}>
            <span className="dot" style={{ background: r.space_color }} />
            {r.space_name}
            {r.ref && (
              <span className="badge grey" style={{ marginLeft: 8, fontSize: 11, fontFamily: 'ui-monospace, monospace' }}>
                {r.ref}
              </span>
            )}
            {r.status === 'cancelled' && (
              <span className="badge red" style={{ marginLeft: 8, fontSize: 11 }}>
                {r.payment_status === 'refunded' ? 'Annulée · Remboursée' : 'Annulée'}
              </span>
            )}
            {r.status !== 'cancelled' && r.payment_status === 'refunded' && (
              <span className="badge" style={{ marginLeft: 8, fontSize: 11, background: 'rgba(180,83,9,0.14)', color: 'var(--amber)' }}>
                {r.refund_resolution === 'goodwill' ? 'Remboursée (geste commercial)' : 'Remboursée (à qualifier)'}
              </span>
            )}
            {r.status !== 'cancelled' && r.payment_status !== 'refunded' && r.was_moved ? (
              <span className="badge grey" style={{ marginLeft: 8, fontSize: 11 }}>Déplacée</span>
            ) : null}
          </h2>
          <button className="ghost" style={{ color: 'var(--ink)', border: '1px solid var(--line)' }} onClick={onClose}>✕</button>
        </div>

        {Array.isArray(events) && (
          <div className="crm-pills" style={{ marginBottom: 14 }}>
            <button
              type="button"
              className={`crm-pill ${tab === 'detail' ? 'active' : ''}`}
              onClick={() => setTab('detail')}
            >
              Détails &amp; codes
            </button>
            <button
              type="button"
              className={`crm-pill ${tab === 'history' ? 'active' : ''}`}
              onClick={() => setTab('history')}
            >
              Historique ({events.length})
            </button>
          </div>
        )}

        {Array.isArray(events) && tab === 'history' ? (
          <ReservationTimeline events={events} />
        ) : (
          <>

        <table style={{ marginBottom: 14 }}>
          <tbody>
            <tr><td className="muted">Membre</td><td><strong>{r.member_name}</strong> · {r.member_email}</td></tr>
            <tr><td className="muted">Début</td><td>{fmtDateTime(r.start_at)}</td></tr>
            <tr><td className="muted">Fin</td><td>{fmtDateTime(r.end_at)}</td></tr>
            {r.seats > 1 && <tr><td className="muted">Places</td><td>{r.seats} places</td></tr>}
            <tr><td className="muted">Montant</td><td>{eur(r.price_cents)}{r.refunded_cents > 0 ? ` · remboursé ${eur(r.refunded_cents)}` : ''}</td></tr>
            <tr><td className="muted">Paiement</td><td>{PAY_LABEL[r.payment_status] || r.payment_status || '-'}</td></tr>
            {r.receipt_url && (
              <tr><td className="muted">Reçu</td><td><a href={r.receipt_url} target="_blank" rel="noopener noreferrer">Reçu Stripe ↗</a></td></tr>
            )}
          </tbody>
        </table>

        <AccessPinBlock reservation={r} showPending={false} />
        <VoucherBlock reservation={r} showPending={false} />

        {r.payment_status === 'refunded' && r.status === 'confirmed' && !r.refund_resolution && (
          <div className="card" style={{ background: 'rgba(180, 83, 9, 0.08)', borderColor: 'rgba(180, 83, 9, 0.35)', padding: 14, marginBottom: 14 }}>
            <strong style={{ display: 'block', marginBottom: 6 }}>Remboursement à qualifier</strong>
            <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
              Cette réservation a été remboursée sur Stripe. Précisez s'il s'agit d'une annulation ou d'un geste commercial (client présent) :
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <ActionButton className="small" onClick={() => qualifyRefund('cancelled')} disabled={busy}>
                Annulée et remboursée
              </ActionButton>
              <ActionButton className="outline small" onClick={() => qualifyRefund('goodwill')} disabled={busy}>
                Maintenir confirmée (geste commercial)
              </ActionButton>
            </div>
          </div>
        )}

        {r.status === 'confirmed' && (
          <div className="card" style={{ background: 'rgba(255,255,255,0.55)', padding: 14, marginBottom: 14 }}>
            <div className="flex-between" style={{ marginBottom: 8 }}>
              <strong>Codes d'accès &amp; confirmation</strong>
              {codesMissing && (
                <span className="voucher-tag">Validation manuelle requise</span>
              )}
            </div>
            <div className="row" style={{ marginBottom: 10 }}>
              <div className="field" style={{ flex: 1 }}>
                <label>Code PIN porte</label>
                <input
                  value={accessPin}
                  onChange={(e) => { setAccessPin(e.target.value); setPreview(null); }}
                  placeholder="Ex. 482915"
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Code Wi-Fi</label>
                <input
                  value={voucherCode}
                  onChange={(e) => { setVoucherCode(e.target.value); setPreview(null); }}
                  placeholder="Ex. 12345-67890"
                />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <ActionButton className="outline small" onClick={regenerateCodes} disabled={busy} successLabel="Régénérés">
                Régénérer auto
              </ActionButton>
              <ActionButton className="outline small" onClick={previewEmail} disabled={busy} successLabel="Aperçu prêt">
                Prévisualiser l'e-mail
              </ActionButton>
              <ActionButton
                className="small"
                onClick={saveAndSendCodes}
                disabled={busy || !accessPin.trim() || !voucherCode.trim()}
                loadingLabel="Envoi…"
                successLabel="Envoyé !"
              >
                Enregistrer &amp; envoyer l'e-mail
              </ActionButton>
            </div>
            {preview && (
              <div style={{ marginTop: 12 }}>
                <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                  Objet : <strong>{preview.subject}</strong>
                </div>
                <iframe
                  title="Aperçu e-mail de confirmation"
                  sandbox=""
                  srcDoc={preview.html}
                  style={{ width: '100%', height: 380, border: '1px solid var(--line)', borderRadius: 10, background: '#fff' }}
                />
              </div>
            )}
          </div>
        )}

        <div className="field">
          <label>Note</label>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note interne / commentaire…" />
        </div>

        {r.payment_status === 'refunded' && r.status === 'confirmed' && !r.refund_resolution && (
          <div className="card" style={{ background: 'rgba(180, 83, 9, 0.08)', borderColor: 'rgba(180, 83, 9, 0.35)', padding: 14, marginBottom: 14 }}>
            <strong style={{ display: 'block', marginBottom: 6 }}>Remboursement à qualifier</strong>
            <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
              Cette réservation a été remboursée sur Stripe. Précisez s'il s'agit d'une annulation ou d'un geste commercial (client présent) :
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <ActionButton className="small" onClick={() => qualifyRefund('cancelled')} disabled={busy}>
                Annulée et remboursée
              </ActionButton>
              <ActionButton className="outline small" onClick={() => qualifyRefund('goodwill')} disabled={busy}>
                Maintenir confirmée (geste commercial)
              </ActionButton>
            </div>
          </div>
        )}

        {r.status === 'confirmed' && (
          <div className="card" style={{ background: 'rgba(255,255,255,0.5)', padding: 14, marginBottom: 14 }}>
            <label style={{ marginBottom: 8 }}>Déplacer le créneau</label>
            <div className="row">
              <DatePicker
                label="Date"
                value={date}
                onChange={setDate}
                permissive
                availability={r.space_id ? { spaceId: r.space_id, seats: r.seats || 1, ...formuleOf(r), excludeReservationId: r.id } : undefined}
              />
              <div className="field"><label>Début</label><TimeSelect value={start} onChange={(e) => setStart(e.target.value)} /></div>
              <div className="field"><label>Fin</label><TimeSelect value={end} onChange={(e) => setEnd(e.target.value)} /></div>
            </div>
          </div>
        )}

        <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          Notifier l'utilisateur par email de cette action
        </label>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <ActionButton onClick={saveNote} disabled={busy}>Enregistrer la note</ActionButton>
          {r.payment_status === 'refunded' && r.status === 'confirmed' && !r.refund_resolution && (
          <div className="card" style={{ background: 'rgba(180, 83, 9, 0.08)', borderColor: 'rgba(180, 83, 9, 0.35)', padding: 14, marginBottom: 14 }}>
            <strong style={{ display: 'block', marginBottom: 6 }}>Remboursement à qualifier</strong>
            <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
              Cette réservation a été remboursée sur Stripe. Précisez s'il s'agit d'une annulation ou d'un geste commercial (client présent) :
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <ActionButton className="small" onClick={() => qualifyRefund('cancelled')} disabled={busy}>
                Annulée et remboursée
              </ActionButton>
              <ActionButton className="outline small" onClick={() => qualifyRefund('goodwill')} disabled={busy}>
                Maintenir confirmée (geste commercial)
              </ActionButton>
            </div>
          </div>
        )}

        {r.status === 'confirmed' && (
            <>
              <ActionButton className="outline" onClick={move} disabled={busy} successLabel="Déplacée !">Déplacer</ActionButton>
              <ActionButton className="outline" style={{ color: 'var(--red)', borderColor: 'var(--red)' }} onClick={cancel} disabled={busy} successLabel="Annulée">
                Annuler la réservation
              </ActionButton>
            </>
          )}
          <ActionButton className="danger" onClick={remove} disabled={busy} style={{ marginLeft: 'auto' }} successLabel="Supprimée">Supprimer</ActionButton>
        </div>
          </>
        )}
      </div>
    </div>
  );
}
