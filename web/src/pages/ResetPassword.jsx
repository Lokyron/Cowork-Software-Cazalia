import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import PasswordInput from '../components/PasswordInput.jsx';
import BackLink from '../components/BackLink.jsx';
import { checkPassword, PASSWORD_RULE } from '../password.js';
import { useToast } from '../components/Toast.jsx';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';

export default function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const act = useActionState();
  const token = params.get('token') || '';

  const [state, setState] = useState('checking'); // checking | valid | invalid | done
  const [email, setEmail] = useState('');
  const [form, setForm] = useState({ next: '', confirm: '' });

  useEffect(() => {
    if (!token) { setState('invalid'); return; }
    api.get(`/auth/reset-password/${encodeURIComponent(token)}`)
      .then((r) => { setEmail(r.email); setState('valid'); })
      .catch(() => setState('invalid'));
  }, [token]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const faiblesse = checkPassword(form.next);
    if (faiblesse) { toast.error('Mot de passe invalide', faiblesse); return; }
    if (form.next !== form.confirm) { toast.error('Erreur', 'La confirmation ne correspond pas.'); return; }
    try {
      await act.run(async () => {
        await api.post('/auth/reset-password', { token, new_password: form.next });
      });
      toast.ok('Mot de passe mis à jour', 'Vous pouvez maintenant vous connecter.');
      setState('done');
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    }
  };

  return (
    <div className="auth-wrap">
      <div className="card">
        <BackLink to="/" label="Retour à l'accueil" />
        <h1>Réinitialiser le mot de passe</h1>

        {state === 'checking' && <p className="muted">Vérification du lien…</p>}

        {state === 'invalid' && (
          <>
            <div className="alert error">Ce lien est invalide ou expiré.</div>
            <p className="muted" style={{ fontSize: 14 }}>
              Demandez un nouveau lien à l'accueil. <Link to="/login">Retour à la connexion</Link>
            </p>
          </>
        )}

        {state === 'valid' && (
          <>
            <p className="subtitle">Compte : <strong>{email}</strong></p>
            <form onSubmit={submit}>
              <div className="field">
                <label>Nouveau mot de passe</label>
                <PasswordInput value={form.next} onChange={set('next')} autoComplete="new-password" required />
                <small className="hint">{PASSWORD_RULE}</small>
              </div>
              <div className="field">
                <label>Confirmer</label>
                <PasswordInput value={form.confirm} onChange={set('confirm')} autoComplete="new-password" required />
              </div>
              <ActionButton type="submit" actionState={act.state} loadingLabel="Mise à jour…" successLabel="Mis à jour !" style={{ width: '100%' }}>
                Définir le mot de passe
              </ActionButton>
            </form>
          </>
        )}

        {state === 'done' && (
          <>
            <div className="alert ok">Mot de passe mis à jour. Vous pouvez vous connecter.</div>
            <button style={{ width: '100%' }} onClick={() => navigate('/login')}>Se connecter</button>
          </>
        )}
      </div>
    </div>
  );
}
