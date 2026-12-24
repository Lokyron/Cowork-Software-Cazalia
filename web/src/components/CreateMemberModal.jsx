import { useState } from 'react';
import { api, msg } from '../api.js';
import ActionButton, { useActionState } from './ActionButton.jsx';
import { useToast } from './Toast.jsx';

// Création d'un compte membre par l'admin (mot de passe par défaut + changement forcé).
export default function CreateMemberModal({ onClose, onCreated }) {
  const { toast } = useToast();
  const [form, setForm] = useState({ first_name: '', last_name: '', email: '', phone: '', billing_address: '', role: 'member' });
  const [created, setCreated] = useState(null); // { user, default_password }
  const [welcomePreview, setWelcomePreview] = useState(null);
  const [welcomeResult, setWelcomeResult] = useState(null);
  const createAct = useActionState();
  const previewAct = useActionState();
  const sendAct = useActionState();

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!form.first_name.trim() || !form.last_name.trim() || !form.email.trim() || !form.phone.trim() || !form.billing_address.trim()) {
      toast.error('Champs manquants', 'Tous les champs sont obligatoires.');
      return;
    }
    try {
      await createAct.run(async () => {
        const res = await api.post('/admin/users', form);
        setCreated(res);
        setWelcomePreview(null);
        setWelcomeResult(null);
        onCreated?.(res.user);
        toast.ok('Compte créé', res.user.display_name);
      });
    } catch (err) {
      toast.error('Création impossible', msg(err.code));
    }
  };

  const loadWelcomePreview = async () => {
    if (!created) return;
    try {
      await previewAct.run(async () => {
        const res = await api.post(`/admin/users/${created.user.id}/welcome-email/preview`, {
          temp_password: created.default_password,
        });
        setWelcomePreview(res);
      });
    } catch (err) {
      toast.error('Aperçu impossible', msg(err.code, err.serverMessage));
    }
  };

  const sendWelcomeEmail = async () => {
    if (!created) return;
    setWelcomeResult(null);
    try {
      await sendAct.run(async () => {
        const res = await api.post(`/admin/users/${created.user.id}/welcome-email`, {
          temp_password: created.default_password,
        });
        if (res && (res.email_sent === false || res.sent === false)) {
          const reason = res.reason || res.message || 'Transport e-mail non configuré.';
          setWelcomeResult({ ok: false, message: reason });
          toast.error('Envoi impossible', reason);
        } else {
          const okMsg = `E-mail de bienvenue envoyé à ${res?.email || created.user.email}.`;
          setWelcomeResult({ ok: true, message: okMsg });
          toast.ok('E-mail envoyé', created.user.email);
        }
      });
    } catch (err) {
      const reason = msg(err.code, err.serverMessage);
      setWelcomeResult({ ok: false, message: reason });
      toast.error('Envoi impossible', reason);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal"
        onClick={(e) => e.stopPropagation()}
        style={welcomePreview ? { maxWidth: 680, width: '95vw' } : undefined}
      >
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <h2 style={{ margin: 0 }}>Nouveau membre</h2>
          <button className="ghost" style={{ color: 'var(--ink)', border: '1px solid var(--line)' }} onClick={onClose}>✕</button>
        </div>

        {created ? (
          <>
            <div className="alert ok">Compte créé pour <strong>{created.user.display_name}</strong>.</div>
            <p>
              Un mot de passe provisoire unique et aléatoire a été généré. Communiquez-lui ces identifiants
              (ou envoyez-lui l’e-mail de bienvenue) ; il devra le changer à sa première connexion :
            </p>
            <table style={{ marginBottom: 16 }}>
              <tbody>
                <tr><td className="muted">Email</td><td><strong>{created.user.email}</strong></td></tr>
                <tr>
                  <td className="muted">Mot de passe provisoire</td>
                  <td><strong style={{ fontFamily: 'ui-monospace, monospace' }}>{created.default_password}</strong></td>
                </tr>
              </tbody>
            </table>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              <ActionButton
                type="button"
                className="outline"
                actionState={previewAct.state}
                onClick={loadWelcomePreview}
                loadingLabel="Chargement…"
                successLabel="Aperçu prêt"
              >
                Prévisualiser l'e-mail de bienvenue
              </ActionButton>
              <ActionButton
                type="button"
                actionState={sendAct.state}
                onClick={sendWelcomeEmail}
                loadingLabel="Envoi…"
                successLabel="Envoyé !"
                errorLabel="Échec"
              >
                Envoyer l'e-mail de bienvenue
              </ActionButton>
            </div>

            {welcomeResult && (
              <div className={`alert ${welcomeResult.ok ? 'ok' : 'error'}`}>
                {welcomeResult.message}
              </div>
            )}

            {welcomePreview && (
              <div style={{ marginBottom: 14 }}>
                <div className="card" style={{ padding: '10px 14px', marginBottom: 10, fontSize: 13.5 }}>
                  <div><span className="muted">Destinataire :</span> <strong>{created.user.email}</strong></div>
                  <div style={{ marginTop: 4 }}><span className="muted">Sujet :</span> <strong>{welcomePreview.subject}</strong></div>
                </div>
                {welcomePreview.html ? (
                  <iframe
                    title="Aperçu de l’e-mail de bienvenue"
                    srcDoc={welcomePreview.html}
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
                  }}>{welcomePreview.text || ''}</pre>
                )}
              </div>
            )}

            <button type="button" className="outline" onClick={onClose}>Fermer</button>
          </>
        ) : (
          <>
            <form onSubmit={submit}>
              <div className="row">
                <div className="field"><label>Prénom</label><input value={form.first_name} onChange={set('first_name')} required /></div>
                <div className="field"><label>Nom</label><input value={form.last_name} onChange={set('last_name')} required /></div>
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <div className="field"><label>Email</label><input type="email" value={form.email} onChange={set('email')} required /></div>
                <div className="field"><label>Téléphone</label><input type="tel" value={form.phone} onChange={set('phone')} required /></div>
              </div>
              <div className="field" style={{ marginTop: 12 }}>
                <label>Adresse de facturation</label>
                <textarea
                  rows={2}
                  value={form.billing_address}
                  onChange={set('billing_address')}
                  placeholder="N°, rue, code postal, ville"
                  required
                />
              </div>
              <div className="field" style={{ marginTop: 12, maxWidth: 200 }}>
                <label>Rôle</label>
                <select value={form.role} onChange={set('role')}>
                  <option value="member">Membre</option>
                  <option value="admin">Administrateur</option>
                </select>
              </div>
              <p className="muted" style={{ fontSize: 13 }}>
                Un mot de passe provisoire sera attribué automatiquement ; l'utilisateur devra le changer à sa première connexion.
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <ActionButton type="submit" actionState={createAct.state} loadingLabel="Création…" successLabel="Créé !" errorLabel="Échec">
                  Créer le compte
                </ActionButton>
                <button type="button" className="outline" onClick={onClose}>Annuler</button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
