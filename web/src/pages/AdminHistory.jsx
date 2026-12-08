import { useEffect, useState, useCallback } from 'react';
import { api } from '../api.js';
import { fmtDateTime } from '../time.js';
import ReservationTimeline from '../components/ReservationTimeline.jsx';
import {
  IconRefresh,
  IconSearch,
  IconX,
} from '../components/Icons.jsx';

const eur = (cents) => ((Number(cents) || 0) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

function coverageLabel(r) {
  if (r.payment_method === 'SUBSCRIPTION_UNLIMITED') return 'Inclus abonnement';
  if (r.payment_method === 'SUBSCRIPTION_QUOTA') return `Abonnement (${r.quota_days || 0} j)`;
  if (r.promo_code) return `${eur(r.paid_cents ?? 0)} (${r.promo_code})`;
  if (r.payment_method === 'FREE_ADMIN' && r.payment_status === 'free' && !(r.paid_cents > 0)) return 'Offert (admin)';
  return eur(r.paid_cents ?? r.price_cents);
}

function StatusBadge({ r }) {
  if (r.status !== 'confirmed') return <span className="badge red">Annulée</span>;
  if (r.moved_count > 0) return <span className="badge" style={{ background: 'rgba(180,83,9,0.14)', color: 'var(--amber)' }}>Déplacée</span>;
  return <span className="badge green">Confirmée</span>;
}

const EVENT_SHORT = {
  created: 'Créée',
  moved: 'Déplacée',
  note_updated: 'Note modifiée',
  cancelled: 'Annulée',
  refunded: 'Remboursée',
};

export default function AdminHistory() {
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
    } finally {
      setLoading(false);
    }
  }, [q, status]);

  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);

  const openDetail = async (id) => {
    const r = await api.get(`/admin/reservations/${id}/events`);
    setSelected(r);
  };

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Historique des réservations</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Vue globale et journal complet des créations, déplacements et annulations.
          </p>
        </div>
        <div className="crm-header-actions">
          <button type="button" className="outline" onClick={load} disabled={loading}>
            <IconRefresh size={15} /> Actualiser
          </button>
        </div>
      </div>

      <div className="card crm-toolbar">
        <div className="crm-toolbar-row">
          <div className="crm-search-box">
            <IconSearch size={16} className="crm-search-icon" />
            <input
              type="search"
              placeholder="Numéro (CAZ-…), membre, e-mail, espace ou code promo…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filtrer par statut">
            <option value="ALL">Toutes les réservations</option>
            <option value="confirmed">Confirmées</option>
            <option value="moved">Ayant été déplacées</option>
            <option value="cancelled">Annulées</option>
          </select>
        </div>
        <div className="crm-pills">
          {[
            ['ALL', 'Toutes'],
            ['confirmed', 'Confirmées'],
            ['moved', 'Déplacées'],
            ['cancelled', 'Annulées'],
          ].map(([val, label]) => (
            <button
              key={val}
              type="button"
              className={`crm-pill ${status === val ? 'active' : ''}`}
              onClick={() => setStatus(val)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        {loading && !rows.length ? (
          <p className="muted">Chargement…</p>
        ) : (
          <>
            <div className="table-wrap history-desktop-table">
              <table>
                <thead>
                  <tr>
                    <th>Référence</th>
                    <th>Membre</th>
                    <th>Espace &amp; Créneau</th>
                    <th>Couverture / Montant</th>
                    <th>Statut</th>
                    <th>Dernière action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="row-clickable" onClick={() => openDetail(r.id)}>
                      <td>
                        <span className="badge grey" style={{ fontFamily: 'ui-monospace, monospace' }}>
                          {r.ref || `#${r.id}`}
                        </span>
                      </td>
                      <td>
                        <strong>{r.member_name}</strong>
                        <div className="muted" style={{ fontSize: 12 }}>{r.member_email}</div>
                      </td>
                      <td>
                        <strong>{r.space_name}</strong>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {fmtDateTime(r.start_at)} → {fmtDateTime(r.end_at)}
                        </div>
                      </td>
                      <td style={{ fontSize: 13 }}>{coverageLabel(r)}</td>
                      <td><StatusBadge r={r} /></td>
                      <td className="muted" style={{ fontSize: 12.5 }}>
                        {r.last_event
                          ? `${EVENT_SHORT[r.last_event.event_type] || r.last_event.event_type} le ${fmtDateTime(r.last_event.created_at)}${r.last_event.actor_name ? ` par ${r.last_event.actor_name}` : ''}`
                          : fmtDateTime(r.created_at)}
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr><td colSpan={6} className="muted">Aucune réservation trouvée.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="history-mobile-list">
              {rows.map((r) => (
                <div
                  key={r.id}
                  className="history-mobile-card"
                  onClick={() => openDetail(r.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openDetail(r.id); }}
                >
                  <div className="history-mobile-top">
                    <span className="badge grey" style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11 }}>
                      {r.ref || `#${r.id}`}
                    </span>
                    <StatusBadge r={r} />
                  </div>
                  <div className="history-mobile-space">{r.space_name}</div>
                  <div className="history-mobile-slot">
                    {fmtDateTime(r.start_at)} → {fmtDateTime(r.end_at)}
                  </div>
                  <div className="history-mobile-meta">
                    <strong>{r.member_name}</strong>
                    <span>{coverageLabel(r)}</span>
                  </div>
                  <div className="history-mobile-foot">
                    {r.last_event
                      ? `${EVENT_SHORT[r.last_event.event_type] || r.last_event.event_type} le ${fmtDateTime(r.last_event.created_at)}`
                      : fmtDateTime(r.created_at)}
                  </div>
                </div>
              ))}
              {rows.length === 0 && (
                <p className="muted" style={{ margin: 0 }}>Aucune réservation trouvée.</p>
              )}
            </div>
          </>
        )}
      </div>

      {selected && (
        <div className="modal-overlay" onClick={() => setSelected(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(680px, 100%)' }}>
            <div className="flex-between" style={{ marginBottom: 8 }}>
              <div>
                <span className="badge grey" style={{ fontFamily: 'ui-monospace, monospace' }}>
                  {selected.reservation.ref || `#${selected.reservation.id}`}
                </span>
                <h2 style={{ margin: '8px 0 2px' }}>
                  {selected.reservation.space_name} — {selected.reservation.member_name}
                </h2>
                <div className="muted" style={{ fontSize: 13 }}>
                  {fmtDateTime(selected.reservation.start_at)} → {fmtDateTime(selected.reservation.end_at)} · {coverageLabel(selected.reservation)}
                </div>
              </div>
              <button type="button" className="outline small" onClick={() => setSelected(null)}>
                <IconX size={14} /> Fermer
              </button>
            </div>

            <div style={{ marginTop: 16 }}>
              <ReservationTimeline events={selected.events} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
