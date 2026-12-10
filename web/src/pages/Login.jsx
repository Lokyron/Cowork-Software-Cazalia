import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { msg } from '../api.js';
import PasswordInput from '../components/PasswordInput.jsx';
import BackLink from '../components/BackLink.jsx';
import { checkPassword, PASSWORD_RULE } from '../password.js';

const DISCOVERY_OPTIONS = [
  'Réseaux sociaux',
  'Bouche-à-oreille',
  'Recherche / Publicité sur internet',
  'Publicité / Affichage dans la rue',
  'Passage devant le lieu',
  'Événement / Partenaire',
  'Autre',
];
const Req = () => <span className="req-star" aria-hidden="true">*</span>;

export default function Login() {
  const { login, register } = useAuth();
  const navigate = useNavigate();
  // Arrivée avec une intention d'abonnement (cf. Pricing : sessionStorage
  // `pendingTier`) : on ouvre directement sur la création de compte, car la
  // personne non connectée est presque toujours un nouveau client.
  const [mode, setMode] = useState(() => {
    try { return sessionStorage.getItem('pendingTier') ? 'register' : 'login'; }
    catch { return 'login'; }
  });
  const [form, setForm] = useState({
    email: '', password: '', password2: '', first_name: '', last_name: '', phone: '', billing_address: '',
  });
  const [discoveryChoice, setDiscoveryChoice] = useState('');
  const [discoveryOther, setDiscoveryOther] = useState('');
  const [cguAccepted, setCguAccepted] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState(false); // étape code 2FA
  const [code, setCode] = useState('');

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'login') {
        const res = await login(form.email, form.password, mfa ? code : undefined);
        if (res?.mfa_required) { setMfa(true); return; } // demande le code
        navigate(res?.user?.role === 'admin' ? '/admin' : '/mon-espace');
        return;
      }
      // Contrôle local avant l'appel réseau : le serveur applique la même
      // politique (`assertStrongPassword`) et reste seul juge.
      const faiblesse = checkPassword(form.password);
      if (faiblesse) { setError(faiblesse); return; }
      if (form.password !== form.password2) { setError('Les deux mots de passe ne correspondent pas.'); return; }
      if (!cguAccepted) { setError(msg('CGU_NON_ACCEPTEES')); return; }
      const { password2: _ignore, ...payload } = form;
      const discovery_source = discoveryChoice === 'Autre'
        ? (discoveryOther.trim() ? `Autre : ${discoveryOther.trim()}` : 'Autre')
        : (discoveryChoice || null);
      await register({ ...payload, discovery_source, cgu_accepted: true });
      navigate('/mon-espace');
    } catch (err) {
      setError(msg(err.code));
    } finally {
      setBusy(false);
    }
  };

  const cancelMfa = () => { setMfa(false); setCode(''); setError(null); };

  return (
    <div className="auth-wrap">
      <div className="card">
        <BackLink to="/" label="Retour à l'accueil" />
        <img src="/images/logo-cazalia.svg" className="login-logo" alt="Cazalia" />
        <p className="subtitle" style={{ textAlign: 'center' }}>
          {mfa
            ? 'Vérification en deux étapes.'
            : mode === 'login' ? 'Connexion à votre espace.' : 'Créer un compte membre.'}
        </p>

        {mfa ? (
          <form onSubmit={submit}>
            <p className="muted" style={{ fontSize: 14, marginTop: 0 }}>
              Saisissez le code à 6 chiffres de votre application d'authentification.
            </p>
            <div className="field">
              <label>Code de vérification</label>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                autoFocus
                required
                style={{ letterSpacing: '4px', textAlign: 'center', fontSize: 20 }}
              />
            </div>
            {error && <div className="alert error">{error}</div>}
            <button type="submit" disabled={busy} style={{ width: '100%' }}>
              {busy ? '…' : 'Vérifier'}
            </button>
            <p className="muted" style={{ marginTop: 14, fontSize: 14, textAlign: 'center' }}>
              <a href="#" onClick={(e) => { e.preventDefault(); cancelMfa(); }}>← Revenir à la connexion</a>
            </p>
          </form>
        ) : (
        <>
        <form onSubmit={submit}>
          {mode === 'register' && (
            <>
              <p className="muted" style={{ fontSize: 12.5, margin: '0 0 12px' }}>
                <Req /> Champs obligatoires
              </p>
              <div className="row">
                <div className="field">
                  <label>Prénom <Req /></label>
                  <input value={form.first_name} onChange={set('first_name')} autoComplete="given-name" required />
                </div>
                <div className="field">
                  <label>Nom <Req /></label>
                  <input value={form.last_name} onChange={set('last_name')} autoComplete="family-name" required />
                </div>
              </div>
              <div className="field">
                <label>Téléphone <Req /></label>
                <input type="tel" value={form.phone} onChange={set('phone')} autoComplete="tel" placeholder="06 12 34 56 78" required />
              </div>
              <div className="field">
                <label>Adresse de facturation <Req /></label>
                <textarea
                  rows={2}
                  value={form.billing_address}
                  onChange={set('billing_address')}
                  autoComplete="street-address"
                  placeholder="N°, rue, code postal, ville"
                  required
                />
              </div>
            </>
          )}
          <div className="field">
            <label>Email {mode === 'register' && <Req />}</label>
            <input type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
          </div>
          <div className="field">
            <label>Mot de passe {mode === 'register' && <Req />}</label>
            <PasswordInput value={form.password} onChange={set('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required />
            {mode !== 'login' && <small className="hint">{PASSWORD_RULE}</small>}
          </div>
          {mode === 'register' && (
            <div className="field">
              <label>Confirmer le mot de passe <Req /></label>
              <PasswordInput value={form.password2} onChange={set('password2')} autoComplete="new-password" required />
              {form.password2 && form.password !== form.password2
                ? <small className="hint" style={{ color: 'var(--red)' }}>Les deux mots de passe ne correspondent pas.</small>
                : form.password2
                  ? <small className="hint" style={{ color: 'var(--green)' }}>✓ Les mots de passe correspondent</small>
                  : null}
            </div>
          )}
          {mode === 'register' && (
            <div className="field">
              <label>Comment avez-vous connu Cazalia ?</label>
              <select
                value={discoveryChoice}
                onChange={(e) => setDiscoveryChoice(e.target.value)}
              >
                <option value="">— Choisir (facultatif) —</option>
                {DISCOVERY_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
              {discoveryChoice === 'Autre' && (
                <input
                  type="text"
                  maxLength={140}
                  value={discoveryOther}
                  onChange={(e) => setDiscoveryOther(e.target.value)}
                  placeholder="Précisez comment vous nous avez connu…"
                  style={{ marginTop: 8 }}
                />
              )}
            </div>
          )}
          {mode === 'register' && (
            <label className="consent">
              <input type="checkbox" checked={cguAccepted} onChange={(e) => setCguAccepted(e.target.checked)} />
              <span>
                J'ai lu et j'accepte les <Link to="/cgu" target="_blank">CGU</Link> et la{' '}
                <Link to="/cgu#confidentialite" target="_blank">politique de confidentialité</Link>.
              </span>
            </label>
          )}
          {error && <div className="alert error">{error}</div>}
          <button type="submit" disabled={busy} style={{ width: '100%' }}>
            {busy ? '…' : mode === 'login' ? 'Se connecter' : 'Créer le compte'}
          </button>
        </form>
        <p className="muted" style={{ marginTop: 16, fontSize: 14 }}>
          {mode === 'login' ? 'Pas encore de compte ? ' : 'Déjà inscrit ? '}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              setError(null);
              setMode(mode === 'login' ? 'register' : 'login');
            }}
          >
            {mode === 'login' ? "S'inscrire" : 'Se connecter'}
          </a>
        </p>
        {mode === 'login' && (
          <p className="muted" style={{ marginTop: 4, fontSize: 14 }}>
            <a href="#" onClick={(e) => { e.preventDefault(); navigate('/mot-de-passe-oublie'); }}>Mot de passe oublié ?</a>
          </p>
        )}
        </>
        )}
      </div>
    </div>
  );
}
