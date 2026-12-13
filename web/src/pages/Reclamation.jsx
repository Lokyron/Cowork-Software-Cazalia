import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import { useAuth } from '../auth.jsx';
import { fmtDateTime } from '../time.js';
import BackLink from '../components/BackLink.jsx';
import { useToast } from '../components/Toast.jsx';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';

const KINDS = [
  ['annulation', 'Annulation de réservation'],
  ['remboursement', 'Demande de remboursement / avoir'],
  ['autre', 'Autre réclamation'],
];

// Formulaire public de réclamation / demande de remboursement (art. L612-1 s.
// C. conso.). Envoie vers POST /api/claims : trace en base + e-mail à la gérante.
export default function Reclamation() {
  const { user } = useAuth();
  const { toast } = useToast();
  const act = useActionState();
  const [searchParams] = useSearchParams();
  const initialRef = searchParams.get('ref') || '';
  const [fn = '', ...rest] = (user?.display_name || '').trim().split(' ');
  const [form, setForm] = useState({
    first_name: user?.first_name || fn || '',
    last_name: user?.last_name || rest.join(' ') || '',
    email: user?.email || '',
    phone: user?.phone || '',
    reservation_ref: initialRef, kind: 'annulation', message: '', website: '',
  });
  const [myReservations, setMyReservations] = useState([]);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!user) return;
    api.get('/reservations/me')
      .then((r) => setMyReservations((r.reservations || []).filter((x) => x.ref)))
      .catch(() => {});
  }, [user]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (form.message.trim().length < 10) {
      toast.error('Message trop court', 'Merci de détailler votre demande (au moins 10 caractères).');
      return;
    }
    try {
      await act.run(async () => {
        await api.post('/claims', {
          first_name: form.first_name,
          last_name: form.last_name,
          email: form.email,
          phone: form.phone,
          reservation_ref: form.reservation_ref || null,
          kind: form.kind,
          message: form.message,
          website: form.website, // honeypot (doit rester vide)
        });
      });
      toast.ok('Réclamation envoyée', 'Nous avons bien reçu votre demande et reviendrons vers vous dans les meilleurs délais.');
      setDone(true);
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code));
    }
  };

  if (done) {
    return (
      <div className="auth-wrap" style={{ maxWidth: 560 }}>
        <div className="card" style={{ textAlign: 'center' }}>
          <img src="/images/logo-cazalia.svg" className="login-logo" alt="CAZALIA - Coworking Boutonnet" />
          <h1 style={{ marginTop: 4 }}>Réclamation envoyée</h1>
          <p className="subtitle" style={{ marginBottom: 6 }}>
            Nous avons bien reçu votre demande et reviendrons vers vous dans les meilleurs délais à
            l'adresse e-mail indiquée.
          </p>
          <p className="muted" style={{ fontSize: 14 }}>
            <BackLink to="/" label="Retour à l'accueil" />
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="legal">
      <BackLink to="/" label="Retour à l'accueil" />
      <img src="/images/logo-cazalia.svg" className="legal-logo" alt="CAZALIA - Coworking Boutonnet" />
      <h1>Réclamation & remboursement</h1>

      <p>
        Une question sur une réservation, une annulation ou un remboursement&nbsp;? Utilisez ce formulaire.
        Nous recherchons toujours une solution amiable en priorité. Les conditions complètes figurent dans
        nos <Link to="/cgv">conditions générales de vente</Link>.
      </p>

      <h2>Rappel de la politique d'annulation</h2>
      <ul>
        <li><strong>Annulation plus de 24&nbsp;h avant</strong> le début du créneau&nbsp;: remboursement
          intégral.</li>
        <li><strong>Moins de 24&nbsp;h avant ou absence (no-show)</strong>&nbsp;: aucun remboursement.
          Il n'existe pas de remboursement partiel.</li>
        <li><strong>Réservation incluse dans un abonnement</strong>&nbsp;: pas de remboursement&nbsp;; le
          jour de quota est restitué si le créneau est encore à venir.</li>
        <li><strong>Annulation par CAZALIA</strong>&nbsp;: remboursement intégral.</li>
      </ul>
      <p className="muted" style={{ fontSize: 14 }}>
        Seules les réservations ponctuelles réglées à l'unité sont remboursables. Le remboursement est
        traité par la gestionnaire puis recrédité via Stripe sous quelques jours ouvrés.
      </p>

      <h2>Votre demande</h2>
      <form onSubmit={submit} className="card" style={{ padding: 20 }}>
        <div className="row">
          <div className="field">
            <label>Prénom</label>
            <input value={form.first_name} onChange={set('first_name')} autoComplete="given-name" required />
          </div>
          <div className="field">
            <label>Nom</label>
            <input value={form.last_name} onChange={set('last_name')} autoComplete="family-name" required />
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label>E-mail</label>
            <input type="email" value={form.email} onChange={set('email')} autoComplete="email" placeholder="nom@exemple.fr" required />
          </div>
          <div className="field">
            <label>Téléphone</label>
            <input type="tel" value={form.phone} onChange={set('phone')} autoComplete="tel" placeholder="06 12 34 56 78" required />
          </div>
        </div>
        {myReservations.length > 0 && (
          <div className="field">
            <label>Sélectionner une de mes réservations <span className="muted" style={{ fontWeight: 400 }}>(facultatif)</span></label>
            <select
              value={myReservations.some((r) => r.ref === form.reservation_ref) ? form.reservation_ref : ''}
              onChange={(e) => { if (e.target.value) setForm((f) => ({ ...f, reservation_ref: e.target.value })); }}
            >
              <option value="">— Choisir une réservation récente —</option>
              {myReservations.map((r) => (
                <option key={r.id} value={r.ref}>
                  {r.ref} · {r.space_name} ({fmtDateTime(r.start_at)})
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="row">
          <div className="field">
            <label>N° de réservation <span className="muted" style={{ fontWeight: 400 }}>(facultatif)</span></label>
            <input value={form.reservation_ref} onChange={set('reservation_ref')} placeholder="ex. CAZ-2026-00142" />
          </div>
          <div className="field">
            <label>Motif</label>
            <select value={form.kind} onChange={set('kind')}>
              {KINDS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
        </div>
        <div className="field">
          <label>Message</label>
          <textarea rows={5} value={form.message} onChange={set('message')} required
            placeholder="Décrivez votre demande (dates, montant, justificatif éventuel…)." />
        </div>

        {/* Champ piège anti-robot : masqué aux humains, doit rester vide. */}
        <input
          type="text"
          name="website"
          value={form.website}
          onChange={set('website')}
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, opacity: 0 }}
        />

        <p className="muted" style={{ fontSize: 13 }}>
          Pour transmettre un justificatif, vous pouvez le joindre par retour d'e-mail une fois votre
          demande enregistrée. Vos données ne servent qu'au traitement de la réclamation (voir les{' '}
          <Link to="/cgu#confidentialite">CGU &amp; confidentialité</Link>).
        </p>

        <ActionButton type="submit" actionState={act.state} loadingLabel="Envoi…" successLabel="Envoyée !" style={{ width: '100%' }}>
          Envoyer ma réclamation
        </ActionButton>
      </form>

      <p className="muted" style={{ marginTop: 24 }}>
        <BackLink to="/" label="Retour à l'accueil" />
      </p>
    </div>
  );
}
