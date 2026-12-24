import { useEffect, useState } from 'react';
import { api, msg } from '../api.js';
import { useToast } from './Toast.jsx';

/**
 * Modale de confirmation et de prévisualisation pour forcer le changement de mot
 * de passe d'un membre (révocation immédiate des sessions + e-mail d'information).
 */
export default function ForcePasswordChangeModal({ member, onClose, onDone }) {
  const { toast } = useToast();
  const [preview, setPreview] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!member?.id) return;
    let cancelled = false;
    setPreview(null);
    setPreviewError(null);
    setResult(null);
    setLoadingPreview(true);

    api.post(`/admin/users/${member.id}/force-password-change/preview`)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err) => {
        if (!cancelled) setPreviewError(msg(err.code, err.serverMessage));
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [member?.id]);

  if (!member) return null;

  const handleConfirm = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await api.post(`/admin/users/${member.id}/force-password-change`);
      if (res && res.email_sent === false) {
        const reason = res.reason || res.message || 'Transport e-mail non configuré.';
        setResult({
          ok: true,
          message: `Changement de mot de passe forcé et sessions révoquées, mais l’e-mail n’a pas pu être envoyé (${reason}).`,
        });
        toast.ok('Changement de mot de passe forcé', 'Sessions révoquées (e-mail non envoyé).');
      } else {
        setResult({
          ok: true,
          message: `Toutes les sessions ont été révoquées et l’e-mail a été envoyé à ${res?.email || member.email}.`,
        });
        toast.ok('Changement de mot de passe forcé', `E-mail envoyé à ${res?.email || member.email}.`);
      }
      onDone?.();
    } catch (err) {
      const reason = msg(err.code, err.serverMessage);
      setResult({ ok: false, message: reason });
      toast.error('Opération impossible', reason);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="force-pwd-title"
      onClick={() => !busy && onClose?.()}
    >
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680, width: '95vw' }}>
        <div className="flex-between" style={{ marginBottom: 12 }}>
          <h2 id="force-pwd-title" style={{ margin: 0 }}>Forcer le changement de mot de passe</h2>
          <button type="button" className="ghost small" onClick={onClose} disabled={busy} aria-label="Fermer">✕</button>
        </div>

        <div className="alert error" style={{ marginTop: 0 }}>
          <strong>Attention :</strong> toutes les sessions actives de{' '}
          <strong>{member.display_name || member.email}</strong> seront révoquées immédiatement
          (déconnexion sur tous ses appareils) et il devra définir un nouveau mot de passe lors
          de sa prochaine connexion.
        </div>

        {loadingPreview && <p className="muted">Chargement de l’aperçu de l’e-mail…</p>}
        {previewError && <div className="alert error">Aperçu indisponible : {previewError}</div>}

        {preview && (
          <>
            <div className="card" style={{ padding: '10px 14px', marginBottom: 12, fontSize: 13.5 }}>
              <div><span className="muted">Destinataire :</span> <strong>{preview.to || member.email}</strong></div>
              <div style={{ marginTop: 4 }}><span className="muted">Sujet :</span> <strong>{preview.subject}</strong></div>
            </div>
            {preview.html ? (
              <iframe
                title="Aperçu de l’e-mail"
                srcDoc={preview.html}
                sandbox=""
                style={{
                  width: '100%',
                  height: 360,
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                  background: '#fff',
                  colorScheme: 'light',
                }}
              />
            ) : (
              <pre style={{
                margin: 0,
                padding: 12,
                border: '1px solid var(--line)',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.6)',
                whiteSpace: 'pre-wrap',
                fontSize: 13,
              }}>{preview.text || ''}</pre>
            )}
          </>
        )}

        {result && (
          <div className={`alert ${result.ok ? 'ok' : 'error'}`}>
            {result.message}
          </div>
        )}

        <div className="flex-between" style={{ marginTop: 14, gap: 10 }}>
          <button type="button" className="outline" onClick={onClose} disabled={busy}>
            {result?.ok ? 'Fermer' : 'Annuler'}
          </button>
          {!result?.ok && (
            <button type="button" className="danger" onClick={handleConfirm} disabled={busy}>
              {busy ? 'Envoi en cours…' : 'Confirmer et envoyer'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
