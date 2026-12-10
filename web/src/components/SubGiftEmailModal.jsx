/**
 * Modale de prévisualisation de l'e-mail d'abonnement offert avant envoi.
 */
export default function SubGiftEmailModal({ preview, busy, onConfirm, onClose }) {
  if (!preview) return null;

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="sub-gift-preview-title" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680, width: '95vw' }}>
        <div className="flex-between" style={{ marginBottom: 12 }}>
          <h2 id="sub-gift-preview-title" style={{ margin: 0 }}>Aperçu de l’e-mail</h2>
          <button type="button" className="ghost small" onClick={onClose} disabled={busy} aria-label="Fermer">✕</button>
        </div>

        <div className="card" style={{ padding: '10px 14px', marginBottom: 12, fontSize: 13.5 }}>
          <div><span className="muted">Destinataire :</span> <strong>{preview.to}</strong></div>
          <div style={{ marginTop: 4 }}><span className="muted">Sujet :</span> <strong>{preview.subject}</strong></div>
        </div>

        <iframe
          title="Aperçu de l’e-mail"
          srcDoc={preview.html}
          sandbox=""
          style={{
            width: '100%',
            height: 430,
            border: '1px solid var(--line)',
            borderRadius: 10,
            background: '#fff',
            colorScheme: 'light',
          }}
        />

        <div className="flex-between" style={{ marginTop: 14, gap: 10 }}>
          <button type="button" className="outline" onClick={onClose} disabled={busy}>
            Annuler
          </button>
          <button type="button" onClick={onConfirm} disabled={busy}>
            {busy ? 'Envoi en cours…' : 'Envoyer l’e-mail'}
          </button>
        </div>
      </div>
    </div>
  );
}
