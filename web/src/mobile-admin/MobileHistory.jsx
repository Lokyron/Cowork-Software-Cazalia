import { useEffect, useState, useCallback } from 'react';
import { api, msg } from '../api.js';
import { fmtDateTime } from '../time.js';
import ReservationDetail from '../components/ReservationDetail.jsx';
import { useToast } from '../components/Toast.jsx';
import { IconRefresh, IconSearch } from '../components/Icons.jsx';
import './mobile-admin.css';

const eur = (cents) => ((Number(cents) || 0) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

function coverageLabel(r) {
  if (r.payment_method === 'SUBSCRIPTION_UNLIMITED') return 'Inclus abonnement';
  if (r.payment_method === 'SUBSCRIPTION_QUOTA') return `Abonnement (${r.quota_days || 0} j)`;
  if (r.promo_code) return `${eur(r.paid_cents ?? 0)} (${r.promo_code})`;
  if (r.payment_method === 'FREE_ADMIN' && r.payment_status === 'free' && !(r.paid_cents > 0)) return 'Offert (admin)';
  return eur(r.paid_cents ?? r.price_cents);
}

function StatusBadge({ r }) {
  if (r.payment_status === 'refunded') {
    if (r.status === 'cancelled') return <span className="ma-badge red">Annulée · Remboursée</span>;
    if (r.refund_resolution === 'goodwill') return <span className="ma-badge amber">Remboursée (geste commercial)</span>;
    return <span className="ma-badge amber">Remboursée (à qualifier)</span>;
  }
  if (r.status !== 'confirmed') return <span className="ma-badge red">Annulée</span>;
  if (r.moved_count > 0) return <span className="ma-badge amber">Déplacée</span>;
  return <span className="ma-badge green">Confirmée</span>;
}

const EVENT_SHORT = {
  created: 'Créée',
  moved: 'Déplacée',
  note_updated: 'Note modifiée',
  cancelled: 'Annulée',
  refunded: 'Remboursée',
};

export default function MobileHistory() {
  const { toast } = useToast();
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null); // { reservation, events }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (status !== 'ALL') params.set('status', status);
      const r = await api.get(`/admin/reservations/history?${params.toString()}`);
      setRows(r.reservations || []);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    } finally {
      setLoading(false);
    }
  }, [q, status, toast]);

  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);

  const openDetail = async (id) => {
    try {
      const r = await api.get(`/admin/reservations/${id}/events`);
      setSelected(r);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    }
  };

  return (
    <div className="ma-root">
      <div className="ma-header">
        <div className="ma-header-left">
          <div>
            <div className="ma-kicker">Journal</div>
            <h1 className="ma-title">Historique</h1>
          </div>
        </div>
        <div className="ma-header-actions">
          <button type="button" className="ma-icon-btn" onClick={load} disabled={loading} aria-label="Actualiser">
            <IconRefresh size={16} />
          </button>
        </div>
      </div>

      <div className="ma-search-box">
        <IconSearch size={16} className="ma-search-icon" />
        <input
          type="search"
          placeholder="Numéro (CAZ-…), membre, e-mail, espace ou promo…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>

      <div className="ma-chips-scroll">
        {[
          ['ALL', 'Toutes'],
          ['confirmed', 'Confirmées'],
          ['moved', 'Déplacées'],
          ['cancelled', 'Annulées'],
        ].map(([val, label]) => (
          <button
            key={val}
            type="button"
            className={`ma-chip ${status === val ? 'active' : ''}`}
            onClick={() => setStatus(val)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading && !rows.length ? (
        <div className="ma-card ma-empty">Chargement de l’historique…</div>
      ) : rows.length === 0 ? (
        <div className="ma-card ma-empty">Aucune réservation trouvée.</div>
      ) : (
        <div>
          {rows.map((r) => (
            <div
              key={r.id}
              className="ma-arrival-card"
              onClick={() => openDetail(r.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openDetail(r.id); }}
            >
              <div className="ma-arrival-top">
                <span className="ma-badge grey ma-mono">{r.ref || `#${r.id}`}</span>
                <StatusBadge r={r} />
              </div>

              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ma-navy)' }}>
                {r.space_name}{r.seats > 1 ? ` · ${r.seats} places` : ''}
              </div>

              <div style={{ fontSize: 12, color: 'var(--ma-muted)' }}>
                {fmtDateTime(r.start_at)} → {fmtDateTime(r.end_at)}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingTop: 4, borderTop: '1px solid var(--ma-line)' }}>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 12.5, color: 'var(--ma-ink)' }}>{r.member_name}</strong>
                  {r.member_email && (
                    <div style={{ fontSize: 11, color: 'var(--ma-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.member_email}
                    </div>
                  )}
                </div>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ma-navy)', flexShrink: 0 }}>
                  {coverageLabel(r)}
                </span>
              </div>

              <div style={{ fontSize: 11, color: 'var(--ma-muted)' }}>
                {r.last_event
                  ? `${EVENT_SHORT[r.last_event.event_type] || r.last_event.event_type} le ${fmtDateTime(r.last_event.created_at)}${r.last_event.actor_name ? ` par ${r.last_event.actor_name}` : ''}`
                  : fmtDateTime(r.created_at)}
              </div>
            </div>
          ))}
        </div>
      )}

      {selected && (
        <ReservationDetail
          reservation={selected.reservation}
          events={selected.events}
          onClose={() => setSelected(null)}
          onChanged={(opts) => {
            load();
            if (opts?.keepOpen && selected?.reservation?.id) {
              openDetail(selected.reservation.id);
            }
          }}
        />
      )}
    </div>
  );
}
