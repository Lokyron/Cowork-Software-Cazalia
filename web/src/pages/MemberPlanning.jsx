import { useEffect, useState, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { api, msg } from '../api.js';
import { parisTimeHM, fmtDateTime, addDaysStr, startOfWeekStr, todayStr, dayNumLabel } from '../time.js';
import GoogleCalendarLink from '../components/GoogleCalendarLink.jsx';
import WeekGrid from '../components/WeekGrid.jsx';
import DatePicker from '../components/DatePicker.jsx';
import BookingModal from '../components/BookingModal.jsx';
import VoucherBlock from '../components/VoucherBlock.jsx';
import AccessPinBlock from '../components/AccessPinBlock.jsx';
import CancelConfirm from '../components/CancelConfirm.jsx';

export default function MemberPlanning() {
  const [weekStart, setWeekStart] = useState(() => startOfWeekStr(todayStr()));
  const [reservations, setReservations] = useState([]);
  const [closures, setClosures] = useState([]);
  const [selected, setSelected] = useState(null);
  const [booking, setBooking] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [confirming, setConfirming] = useState(null); // id de la résa en attente de confirmation d'annulation
  const [cancelBusy, setCancelBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api.get('/reservations/me');
    setReservations(r.reservations.filter((x) => x.status === 'confirmed' || x.status === 'cancelled'));
  }, []);
  useEffect(() => { load(); }, [load]);

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i)), [weekStart]);
  const today = todayStr();

  useEffect(() => {
    const to = addDaysStr(weekStart, 6);
    api.get(`/closures?from=${encodeURIComponent(weekStart)}&to=${encodeURIComponent(to)}`)
      .then((r) => setClosures(r.closures || []))
      .catch(() => setClosures([]));
  }, [weekStart]);

  const goToday = () => setWeekStart(startOfWeekStr(todayStr()));
  const prev = () => setWeekStart((w) => addDaysStr(w, -7));
  const next = () => setWeekStart((w) => addDaysStr(w, 7));
  const rangeLabel = `${dayNumLabel(weekStart)} - ${dayNumLabel(addDaysStr(weekStart, 6))}`;

  const eur = (cents) => ((Number(cents) || 0) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
  const renderEvent = (ev) => {
    const seatsTag = ev.seats > 1 ? ` · ${ev.seats} places` : '';
    const statusTag = ev.status === 'cancelled'
      ? (ev.payment_status === 'refunded' ? ' (Annulée · Remboursée)' : ' (Annulée)')
      : ev.payment_status === 'refunded'
        ? ' (Remboursée)'
        : ev.was_moved ? ' (Déplacée)' : '';
    return {
      color: ev.space_color,
      tooltip: `${ev.space_name}${seatsTag}, ${parisTimeHM(ev.start_at)}${statusTag}`,
      main: `${ev.space_name}${seatsTag}`,
      sub: ev.status === 'cancelled' ? 'Annulée' : eur(ev.price_cents),
    };
  };

  const cancel = async (id) => {
    if (cancelBusy) return;
    setFeedback(null);
    setCancelBusy(true);
    try {
      const r = await api.del(`/reservations/${id}`);
      setFeedback({
        type: 'ok',
        text: r.refunded ? `Annulée. Un remboursement de ${eur(r.amount)} vous sera effectué sous quelques jours.` : 'Annulée. Hors délai, pas de remboursement.',
      });
      setSelected(null);
      load();
    } catch (err) {
      setFeedback({ type: 'error', text: msg(err.code) });
    } finally {
      setCancelBusy(false);
      setConfirming(null);
    }
  };

  return (
    <div>
      <div className="flex-between" style={{ marginBottom: 16 }}>
        <div>
          <h1>Mon planning</h1>
          <p className="subtitle" style={{ margin: 0 }}>Semaine du {rangeLabel} · glissez sur la grille pour réserver</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="small" onClick={() => setBooking({})}>＋ Réserver</button>
          <button className="outline small" onClick={prev} aria-label="Semaine précédente">‹</button>
          <button className="outline small" onClick={goToday}>Aujourd'hui</button>
          <DatePicker
            weekSelect
            permissive
            min=""
            value={weekStart}
            triggerLabel="Semaine…"
            onChange={(d) => { if (d) setWeekStart(startOfWeekStr(d)); }}
          />
          <button className="outline small" onClick={next} aria-label="Semaine suivante">›</button>
        </div>
      </div>

      {feedback && <div className={`alert ${feedback.type === 'ok' ? 'ok' : 'error'}`}>{feedback.text}</div>}

      <WeekGrid
        days={days}
        today={today}
        events={reservations}
        closures={closures}
        renderEvent={renderEvent}
        onEventClick={setSelected}
        onSelectSlot={(slot) => setBooking(slot)}
      />

      <p className="muted" style={{ marginTop: 14 }}>
        {reservations.length === 0 ? 'Aucune réservation à venir. ' : ''}
        <Link to="/reserver">Réserver plusieurs créneaux →</Link>
      </p>

      {selected && (
        <div className="modal-overlay" onClick={() => { if (!cancelBusy) { setSelected(null); setConfirming(null); } }}>
          <div className="modal" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="flex-between" style={{ marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>
                <span className="dot" style={{ background: selected.space_color }} />
                {selected.space_name}
                {selected.status === 'cancelled' && <span className="badge red" style={{ marginLeft: 8 }}>Annulée</span>}
                {selected.status !== 'cancelled' && selected.was_moved ? <span className="badge grey" style={{ marginLeft: 8 }}>Déplacée</span> : null}
              </h2>
              <button className="ghost" onClick={() => { setSelected(null); setConfirming(null); }} aria-label="Fermer">✕</button>
            </div>
            <table style={{ marginBottom: 14 }}>
              <tbody>
                <tr><td className="muted">Début</td><td style={{ textAlign: 'right' }}>{fmtDateTime(selected.start_at)}</td></tr>
                <tr><td className="muted">Fin</td><td style={{ textAlign: 'right' }}>{fmtDateTime(selected.end_at)}</td></tr>
                <tr><td className="muted">Montant</td><td style={{ textAlign: 'right' }}>{eur(selected.price_cents)}</td></tr>
              </tbody>
            </table>
            {selected.status === 'confirmed' && (
              <>
                <AccessPinBlock reservation={selected} />
                <VoucherBlock reservation={selected} />
              </>
            )}
            <div className="flex-between">
              {selected.status === 'confirmed' ? <GoogleCalendarLink reservation={selected} /> : <span />}
              {selected.status === 'confirmed' && new Date(selected.start_at).getTime() > Date.now() && confirming !== selected.id && (
                <button className="outline small" onClick={() => setConfirming(selected.id)}>Annuler la réservation</button>
              )}
            </div>
            {confirming === selected.id && (
              <CancelConfirm reservation={selected} busy={cancelBusy} onConfirm={() => cancel(selected.id)} onKeep={() => setConfirming(null)} />
            )}
          </div>
        </div>
      )}

      {booking && (
        <BookingModal
          mode="client"
          initial={booking.date ? booking : undefined}
          onClose={() => setBooking(null)}
          onCreated={() => { setBooking(null); load(); }}
        />
      )}
    </div>
  );
}
