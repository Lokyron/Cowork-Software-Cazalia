import { fmtDateTime } from '../time.js';

const eur = (cents) => ((Number(cents) || 0) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

const EVENT_LABELS = {
  created: { title: 'Réservation créée', color: 'var(--green)' },
  moved: { title: 'Réservation déplacée', color: 'var(--amber)' },
  note_updated: { title: 'Note mise à jour', color: 'var(--navy)' },
  cancelled: { title: 'Réservation annulée', color: 'var(--red)' },
  refunded: { title: 'Remboursement effectué', color: 'var(--navy)' },
};

const ROLE_LABEL = { admin: 'admin', member: 'membre', system: 'système' };

function formatEventDetail(ev) {
  const d = ev.details || {};
  const parts = [];
  if (ev.actor_name || ev.actor_role) {
    const who = ev.actor_name || (ev.actor_role === 'system' ? 'Système' : 'Utilisateur');
    const role = ev.actor_role && ev.actor_name ? ` (${ROLE_LABEL[ev.actor_role] || ev.actor_role})` : '';
    parts.push(`Par ${who}${role}`);
  }
  if (ev.event_type === 'created') {
    if (d.start_at && d.end_at) parts.push(`Créneau : ${fmtDateTime(d.start_at)} → ${fmtDateTime(d.end_at)}`);
    if (d.payment_method === 'SUBSCRIPTION_UNLIMITED') parts.push('Inclus dans l’abonnement');
    else if (d.payment_method === 'SUBSCRIPTION_QUOTA') parts.push('Couvert par le quota abonnement');
    else if (d.payment_method === 'FREE_ADMIN') parts.push('Créée gratuitement par l’admin');
    else if (d.paid_cents != null) parts.push(`Payé ${eur(d.paid_cents)}`);
    else if (d.price_cents != null) parts.push(`Montant ${eur(d.price_cents)}`);
    if (d.promo_code) parts.push(`Code promo ${d.promo_code} (−${eur(d.promo_discount_cents || 0)})`);
  }
  if (ev.event_type === 'moved' && d.from && d.to) {
    parts.push(`Ancien : ${fmtDateTime(d.from.start_at)} → ${fmtDateTime(d.from.end_at)}`);
    parts.push(`Nouveau : ${fmtDateTime(d.to.start_at)} → ${fmtDateTime(d.to.end_at)}`);
  }
  if (ev.event_type === 'note_updated') {
    parts.push(d.note ? `Note : « ${d.note} »` : 'Note effacée');
  }
  if (ev.event_type === 'cancelled') {
    if (d.refunded) parts.push(`Remboursement dû : ${eur(d.amount || 0)}`);
    else if (d.quota_recredited > 0) parts.push(`Quota restitué : ${d.quota_recredited} j`);
    else parts.push('Sans remboursement');
  }
  return parts.join(' · ');
}

export default function ReservationTimeline({ events = [] }) {
  if (!events.length) {
    return <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>Aucun événement enregistré pour cette réservation.</p>;
  }
  return (
    <div style={{ position: 'relative', paddingLeft: 20, marginTop: 10 }}>
      <div style={{ position: 'absolute', left: 6, top: 6, bottom: 6, width: 2, background: 'var(--line)' }} />
      {events.map((ev) => {
        const meta = EVENT_LABELS[ev.event_type] || { title: ev.event_type, color: 'var(--navy)' };
        return (
          <div key={ev.id} style={{ position: 'relative', marginBottom: 12 }}>
            <span
              style={{
                position: 'absolute', left: -19, top: 4, width: 10, height: 10,
                borderRadius: '50%', background: meta.color, border: '2px solid #fff',
                boxShadow: '0 0 0 1px var(--line)',
              }}
            />
            <div className="flex-between" style={{ gap: 8 }}>
              <strong style={{ fontSize: 13 }}>{meta.title}</strong>
              <span className="muted" style={{ fontSize: 12 }}>{fmtDateTime(ev.created_at)}</span>
            </div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2, lineHeight: 1.45 }}>
              {formatEventDetail(ev)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
