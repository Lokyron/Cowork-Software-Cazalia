import { useEffect, useState, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import { parisLocalToUtcIso, addDaysStr, startOfWeekStr, todayStr, dayNumLabel } from '../time.js';
import { useToast } from '../components/Toast.jsx';
import ReservationDetail from '../components/ReservationDetail.jsx';
import WeekGrid from '../components/WeekGrid.jsx';
import BookingModal from '../components/BookingModal.jsx';
import AdminCartModal from '../components/AdminCartModal.jsx';
import ClosuresModal from '../components/ClosuresModal.jsx';
import DatePicker from '../components/DatePicker.jsx';
import {
  IconCalendar,
  IconCalendarOff,
  IconCreditCard,
  IconFileText,
  IconPlus,
} from '../components/Icons.jsx';

export default function AdminPlanning() {
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const initialDate = searchParams.get('date');
  const [weekStart, setWeekStart] = useState(() => startOfWeekStr(initialDate || todayStr()));
  const [reservations, setReservations] = useState([]);
  const [closures, setClosures] = useState([]);
  const [selected, setSelected] = useState(null);   // réservation ouverte (détail)
  const [booking, setBooking] = useState(null);      // { date, startHM, endHM } | {} pour la modale
  const [cart, setCart] = useState(false);           // modale panier multi-espaces
  const [showClosures, setShowClosures] = useState(false);

  const load = useCallback(async () => {
    try {
      const from = parisLocalToUtcIso(weekStart, '00:00');
      const to = parisLocalToUtcIso(addDaysStr(weekStart, 7), '00:00');
      const r = await api.get(`/admin/planning?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      setReservations(r.reservations);
      setClosures(r.closures || []);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    }
  }, [weekStart, toast]);
  useEffect(() => { load(); }, [load]);

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i)), [weekStart]);
  const today = todayStr();

  const goToday = () => setWeekStart(startOfWeekStr(todayStr()));
  const prev = () => setWeekStart((w) => addDaysStr(w, -7));
  const next = () => setWeekStart((w) => addDaysStr(w, 7));
  const rangeLabel = `${dayNumLabel(weekStart)} - ${dayNumLabel(addDaysStr(weekStart, 6))}`;

  const renderEvent = (ev) => {
    const seatsTag = ev.seats > 1 ? ` · ${ev.seats} places` : '';
    const statusTag = ev.status === 'cancelled'
      ? (ev.payment_status === 'refunded' ? ' (Annulée · Remboursée)' : ' (Annulée)')
      : ev.payment_status === 'refunded'
        ? ' (Remboursée)'
        : ev.was_moved ? ' (Déplacée)' : '';
    return {
      color: ev.space_color,
      tooltip: `${ev.space_name}${seatsTag}, ${ev.member_name}${statusTag}`,
      main: `${ev.space_name}${seatsTag}`,
      sub: ev.note ? (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {ev.member_name} <IconFileText size={11} />
        </span>
      ) : ev.member_name,
    };
  };

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Planning</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>Semaine du {rangeLabel} · glissez sur la grille pour réserver</p>
        </div>
        <div className="crm-header-actions">
          <button type="button" className="small" onClick={() => setBooking({})}>
            <IconPlus size={15} /> Réserver
          </button>
          <button type="button" className="outline small" onClick={() => setCart(true)}>
            <IconCreditCard size={15} /> Panier
          </button>
          <button type="button" className="outline small" onClick={() => setShowClosures(true)}>
            <IconCalendarOff size={15} /> Fermetures
          </button>
          <button type="button" className="outline small" onClick={prev} aria-label="Semaine précédente">‹</button>
          <button type="button" className="outline small" onClick={goToday}>
            <IconCalendar size={14} /> Aujourd'hui
          </button>
          <DatePicker
            weekSelect
            permissive
            min=""
            value={weekStart}
            triggerLabel="Semaine…"
            onChange={(d) => { if (d) setWeekStart(startOfWeekStr(d)); }}
          />
          <button type="button" className="outline small" onClick={next} aria-label="Semaine suivante">›</button>
        </div>
      </div>

      <WeekGrid
        days={days}
        today={today}
        events={reservations}
        closures={closures}
        allowClosedSelect
        renderEvent={renderEvent}
        onEventClick={setSelected}
        onSelectSlot={(slot) => setBooking(slot)}
      />

      {reservations.length === 0 && (
        <p className="muted" style={{ marginTop: 14 }}>Aucune réservation cette semaine.</p>
      )}

      {selected && (
        <ReservationDetail
          reservation={selected}
          onClose={() => setSelected(null)}
          onChanged={(opts) => { load(); if (!opts?.keepOpen) setSelected(null); }}
        />
      )}

      {booking && (
        <BookingModal
          mode="admin"
          initial={booking.date ? booking : undefined}
          onClose={() => setBooking(null)}
          onCreated={() => { setBooking(null); load(); }}
        />
      )}

      {cart && (
        <AdminCartModal onClose={() => setCart(false)} onCreated={() => load()} />
      )}

      {showClosures && (
        <ClosuresModal onClose={() => setShowClosures(false)} onChanged={() => load()} />
      )}
    </div>
  );
}
