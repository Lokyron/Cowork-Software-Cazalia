import { useState } from 'react';
import { api, msg } from '../api.js';
import PasswordInput from './PasswordInput.jsx';
import { checkPassword, PASSWORD_RULE } from '../password.js';
import { useToast } from './Toast.jsx';
import ActionButton, { useActionState } from './ActionButton.jsx';

// Bloc « changer mon mot de passe » - utilisable par tout utilisateur (admin inclus).
// `forced` : 1re connexion (libellés adaptés). `onDone` : appelé après succès.
export default function ChangePassword({ forced = false, onDone }) {
  const { toast } = useToast();
  const act = useActionState();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const faiblesse = checkPassword(form.next);
    if (faiblesse) { toast.error('Mot de passe invalide', faiblesse); return; }
    if (form.next !== form.confirm) {
      toast.error('Erreur', 'La confirmation ne correspond pas.');
      return;
    }
    try {
      await act.run(async () => {
        await api.post('/auth/change-password', {
          current_password: form.current,
          new_password: form.next,
        });
      });
      setForm({ current: '', next: '', confirm: '' });
      toast.ok('Mot de passe modifié', 'Vos autres appareils ont été déconnectés.');
      onDone?.();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    }
  };

  return (
    <div className="card">
      <h2>{forced ? 'Définissez votre mot de passe' : 'Changer mon mot de passe'}</h2>
      <form onSubmit={submit} style={{ maxWidth: 420 }}>
        <div className="field">
          <label>{forced ? 'Mot de passe actuel (celui qui vous a été communiqué)' : 'Mot de passe actuel'}</label>
          <PasswordInput value={form.current} onChange={set('current')} autoComplete="current-password" required />
        </div>
        <div className="field">
          <label>Nouveau mot de passe</label>
          <PasswordInput value={form.next} onChange={set('next')} autoComplete="new-password" required />
          <small className="hint">{PASSWORD_RULE}</small>
        </div>
        <div className="field">
          <label>Confirmer le nouveau mot de passe</label>
          <PasswordInput value={form.confirm} onChange={set('confirm')} autoComplete="new-password" required />
        </div>
        <ActionButton type="submit" actionState={act.state} loadingLabel="Mise à jour…" successLabel="Modifié !">
          Mettre à jour
        </ActionButton>
      </form>
    </div>
  );
}
