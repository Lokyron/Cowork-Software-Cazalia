import { useEffect, useState } from 'react';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { api, msg } from '../api.js';
import PasswordInput from '../components/PasswordInput.jsx';
import BackLink from '../components/BackLink.jsx';
import { checkPassword, PASSWORD_RULE } from '../password.js';
import { useToast } from '../components/Toast.jsx';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';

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
  const { toast } = useToast();
  const act = useActionState();
  const mfaAct = useActionState();
  const [searchParams] = useSearchParams();
  const rawNext = searchParams.get('next');
  const safeNext = rawNext && rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : null;
  const [googleEnabled, setGoogleEnabled] = useState(false);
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
  const [mfa, setMfa] = useState(false); // étape code 2FA
  const [code, setCode] = useState('');

  useEffect(() => {
    const oauthError = searchParams.get('oauth_error');
    if (oauthError) toast.error('Connexion Google impossible', msg(oauthError));
  }, [searchParams, toast]);

  useEffect(() => {
    let active = true;
    api.get('/auth/providers')
      .then((res) => { if (active) setGoogleEnabled(Boolean(res?.google)); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (mode !== 'login') {
      // Contrôle local avant l'appel réseau : le serveur applique la même
      // politique (`assertStrongPassword`) et reste seul juge.
      const faiblesse = checkPassword(form.password);
      if (faiblesse) { toast.error('Mot de passe invalide', faiblesse); return; }
      if (form.password !== form.password2) { toast.error('Erreur', 'Les deux mots de passe ne correspondent pas.'); return; }
      if (!cguAccepted) { toast.error('CGU requises', msg('CGU_NON_ACCEPTEES')); return; }
    }
    const runner = mfa ? mfaAct : act;
    try {
      await runner.run(async () => {
        if (mode === 'login') {
          const res = await login(form.email, form.password, mfa ? code : undefined);
          if (res?.mfa_required) {
            setMfa(true);
            mfaAct.reset();
            toast.info('Vérification requise', "Saisissez le code de votre application d'authentification.");
            return;
          }
          navigate(safeNext || (res?.user?.role === 'admin' ? '/admin' : '/mon-espace'));
          return;
        }
        const { password2: _ignore, ...payload } = form;
        const discovery_source = discoveryChoice === 'Autre'
          ? (discoveryOther.trim() ? `Autre : ${discoveryOther.trim()}` : 'Autre')
          : (discoveryChoice || null);
        await register({ ...payload, discovery_source, cgu_accepted: true });
        toast.celebrate('Bienvenue chez Cazalia !', 'Votre compte a été créé.');
        navigate(safeNext || '/mon-espace');
      }, { celebrate: mode !== 'login' });
    } catch (err) {
      toast.error('Erreur', msg(err.code));
    }
  };

  const cancelMfa = () => { setMfa(false); setCode(''); act.reset(); mfaAct.reset(); };

  return (
    <div className="auth-wrap">
      <div className="card">
        <BackLink to="/" label="Retour à l'accueil" />
        <img src="/images/logo-cazalia.svg" className="login-logo" alt="Cazalia" />
        <h1 className="subtitle" style={{ textAlign: 'center', fontWeight: 500 }}>
          {mfa
            ? 'Vérification en deux étapes.'
            : mode === 'login' ? 'Connexion à votre espace.' : 'Créer un compte membre.'}
        </h1>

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
            <ActionButton type="submit" actionState={mfaAct.state} loadingLabel="Vérification…" successLabel="Vérifié !" style={{ width: '100%' }}>
              Vérifier
            </ActionButton>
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
          <ActionButton
            type="submit"
            actionState={act.state}
            celebrate={mode !== 'login'}
            loadingLabel={mode === 'login' ? 'Connexion…' : 'Création…'}
            successLabel={mode === 'login' ? 'Connecté !' : 'Compte créé !'}
            style={{ width: '100%' }}
          >
            {mode === 'login' ? 'Se connecter' : 'Créer le compte'}
          </ActionButton>
        </form>
        {googleEnabled && (
          <>
            <div className="muted" style={{ textAlign: 'center', margin: '14px 0', fontSize: 13 }}>
              ou
            </div>
            <button
              type="button"
              className="outline"
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}
              onClick={() => { window.location.href = '/api/auth/google'; }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
                <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
                <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
              </svg>
              Continuer avec Google
            </button>
          </>
        )}
        <p className="muted" style={{ marginTop: 16, fontSize: 14 }}>
          {mode === 'login' ? 'Pas encore de compte ? ' : 'Déjà inscrit ? '}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              act.reset();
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
