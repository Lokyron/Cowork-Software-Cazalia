import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { msg } from '../api.js';

const Req = () => <span className="req-star" aria-hidden="true">*</span>;

/**
 * Modale affichée juste après une première inscription via Google OAuth
 * tant que les informations obligatoires manquantes (adresse de facturation,
 * téléphone s'il n'a pas été récupéré par Google, et CGU) n'ont pas été renseignées.
 */
export default function CompleteProfileModal() {
  const { user, completeProfile, logout } = useAuth();
  const [firstName, setFirstName] = useState(user?.first_name || '');
  const [lastName, setLastName] = useState(user?.last_name || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [billingAddress, setBillingAddress] = useState(user?.billing_address || '');
  const [cguAccepted, setCguAccepted] = useState(Boolean(user?.cgu_accepted));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    setFirstName((prev) => prev || user.first_name || '');
    setLastName((prev) => prev || user.last_name || '');
    setPhone((prev) => prev || user.phone || '');
    setBillingAddress((prev) => prev || user.billing_address || '');
    setCguAccepted((prev) => prev || Boolean(user.cgu_accepted));
  }, [user]);

  if (!user || user.profile_completed !== false) return null;

  const needsName = !user.first_name || !user.last_name;
  const needsPhone = !user.phone;
  const needsCgu = !user.cgu_accepted;

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    if (needsCgu && !cguAccepted) {
      setError(msg('CGU_NON_ACCEPTEES'));
      return;
    }
    setBusy(true);
    try {
      await completeProfile({
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        phone: phone.trim(),
        billing_address: billingAddress.trim(),
        cgu_accepted: cguAccepted,
      });
    } catch (err) {
      setError(msg(err.code, err.serverMessage));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="complete-profile-title">
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
        <h2 id="complete-profile-title" style={{ marginTop: 0 }}>Finalisez votre inscription</h2>
        <p className="muted" style={{ fontSize: 14, marginTop: 4 }}>
          {user.first_name ? `Bienvenue ${user.first_name} ! ` : ''}
          Merci de renseigner les informations manquantes pour activer votre espace Cazalia.
        </p>

        <form onSubmit={submit}>
          {needsName && (
            <div className="row">
              <div className="field">
                <label>Prénom <Req /></label>
                <input
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  autoComplete="given-name"
                  required
                />
              </div>
              <div className="field">
                <label>Nom <Req /></label>
                <input
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  autoComplete="family-name"
                  required
                />
              </div>
            </div>
          )}

          {needsPhone && (
            <div className="field">
              <label>Téléphone <Req /></label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                autoComplete="tel"
                placeholder="06 12 34 56 78"
                required
              />
            </div>
          )}

          <div className="field">
            <label>Adresse de facturation <Req /></label>
            <input
              value={billingAddress}
              onChange={(e) => setBillingAddress(e.target.value)}
              autoComplete="street-address"
              placeholder="12 rue des Lilas, 34090 Montpellier"
              required
            />
          </div>

          {needsCgu && (
            <label className="consent">
              <input
                type="checkbox"
                checked={cguAccepted}
                onChange={(e) => setCguAccepted(e.target.checked)}
              />
              <span>
                J'ai lu et j'accepte les <Link to="/cgu" target="_blank">CGU</Link> et la{' '}
                <Link to="/cgu#confidentialite" target="_blank">politique de confidentialité</Link>.
              </span>
            </label>
          )}

          {error && <div className="alert error">{error}</div>}

          <div className="flex-between" style={{ marginTop: 16, gap: 12 }}>
            <button type="button" className="ghost" onClick={logout} disabled={busy}>
              Déconnexion
            </button>
            <button type="submit" disabled={busy}>
              {busy ? 'Enregistrement…' : 'Valider et accéder à mon espace'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
