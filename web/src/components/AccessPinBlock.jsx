import { useState } from 'react';

// Bloc « Code d'accès porte » (PIN UniFi Access) sur le détail d'une réservation.
// Grisé si la réservation est annulée ou déjà passée. Si le code n'a pas encore
// pu être généré sur une réservation confirmée à venir, affiche un encart grisé
// rassurant indiquant que l'administrateur a été prévenu.
export default function AccessPinBlock({ reservation, showPending = true }) {
  const [copied, setCopied] = useState(false);
  const pin = reservation?.access_pin;
  const expired = reservation?.status === 'cancelled' || new Date(reservation?.end_at).getTime() < Date.now();

  if (!pin) {
    if (!showPending || !reservation || reservation.status !== 'confirmed' || expired) return null;
    return (
      <div className="voucher voucher-pending">
        <div className="voucher-label">
          Code d'accès porte
          <span className="voucher-tag voucher-tag-pending">en attente</span>
        </div>
        <div className="voucher-hint">
          Un incident technique temporaire empêche l'affichage immédiat de votre code d'accès.
          L'administrateur de la plateforme a déjà été prévenu&nbsp;: votre code sera disponible
          très prochainement ici et vous sera envoyé par e-mail.
        </div>
      </div>
    );
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pin);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* presse-papier indisponible */ }
  };

  return (
    <div className={`voucher ${expired ? 'voucher-off' : ''}`}>
      <div className="voucher-label">
        Code d'accès porte
        {expired && <span className="voucher-tag">expiré</span>}
      </div>

      <div className="voucher-row">
        <code className="voucher-code">{pin}</code>
        {!expired && (
          <button type="button" className="outline small" onClick={copy}>
            {copied ? '✓ Copié' : 'Copier'}
          </button>
        )}
      </div>

      {!expired && (
        <div className="voucher-hint">
          Composez ce code sur le <strong>digicode</strong> de la porte pour entrer. Il ne fonctionne que
          <strong> pendant votre créneau réservé</strong> (avec une courte marge avant et après).
        </div>
      )}
    </div>
  );
}
