import { useState } from 'react';
import { api } from '../api.js';
import BackLink from '../components/BackLink.jsx';
import { useToast } from '../components/Toast.jsx';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';

export default function ForgotPassword() {
  const { toast } = useToast();
  const act = useActionState();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    await act.run(async () => {
      // Réponse volontairement identique quel que soit le compte (anti-énumération).
      try { await api.post('/auth/forgot-password', { email }); } catch { /* ignore */ }
    });
    toast.ok('E-mail envoyé', 'Si un compte est associé à cette adresse, un lien de réinitialisation vient d’être envoyé.');
    setSent(true);
  };

  return (
    <div className="auth-wrap">
      <div className="card">
        <BackLink to="/login" label="Retour à la connexion" />
        <h1 style={{ marginTop: 8 }}>Mot de passe oublié</h1>
        {sent ? (
          <div className="alert ok">
            Si un compte est associé à cette adresse, un e-mail de réinitialisation vient d'être envoyé.
            Pensez à vérifier vos spams.
          </div>
        ) : (
          <form onSubmit={submit}>
            <p className="muted" style={{ marginTop: 0, fontSize: 14 }}>
              Indiquez votre adresse e-mail : nous vous enverrons un lien pour choisir un nouveau mot de passe.
            </p>
            <div className="field">
              <label>Email</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required autoFocus />
            </div>
            <ActionButton type="submit" actionState={act.state} loadingLabel="Envoi…" successLabel="Envoyé !" style={{ width: '100%' }}>
              Envoyer le lien
            </ActionButton>
          </form>
        )}
      </div>
    </div>
  );
}
