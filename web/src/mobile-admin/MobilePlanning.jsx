import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, msg } from '../api.js';
import {
  addDaysStr,
  dayNumLabel,
  fmtTime,
  parisDateKey,
  parisLocalToUtcIso,
  startOfWeekStr,
  todayStr,
  weekdayLabel,
} from '../time.js';
import { useToast } from '../components/Toast.jsx';
import DatePicker from '../components/DatePicker.jsx';
import ReservationDetail from '../components/ReservationDetail.jsx';
import BookingModal from '../components/BookingModal.jsx';
import AdminCartModal from '../components/AdminCartModal.jsx';
import ClosuresModal from '../components/ClosuresModal.jsx';
import {
  IconCalendarOff,
  IconCreditCard,
  IconFileText,
  IconPlus,
} from '../components/Icons.jsx';

const eur = (cents) =>
  `${((Number(cents) || 0) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

export default function MobilePlanning() {
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const initialDate = searchParams.get('date');

  const [weekStart, setWeekStart] = useState(() => startOfWeekStr(initialDate || todayStr()));
  const [selectedDate, setSelectedDate] = useState(() => initialDate || todayStr());
  const [spaceFilter, setSpaceFilter] = useState('all');

  const [reservations, setReservations] = useState([]);
  const [closures, setClosures] = useState([]);
  const [spaces, setSpaces] = useState([]);

  const [selected, setSelected] = useState(null);
  const [booking, setBooking] = useState(null);
  const [cart, setCart] = useState(false);
  const [showClosures, setShowClosures] = useState(false);

  const load = useCallback(async () => {
    try {
      const from = parisLocalToUtcIso(weekStart, '00:00');
      const to = parisLocalToUtcIso(addDaysStr(weekStart, 7), '00:00');
      const r = await api.get(`/admin/planning?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      setReservations(r.reservations || []);
      setClosures(r.closures || []);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
    }
  }, [weekStart, toast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api.get('/spaces')
      .then((r) => setSpaces(r.spaces || []))
      .catch(() => {});
  }, []);

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i)), [weekStart]);
  const today = todayStr();

  // Keep selectedDate inside the visible week when weekStart changes
  useEffect(() => {
    if (!days.includes(selectedDate)) {
      setSelectedDate(days.includes(today) ? today : days[0]);
    }
  }, [days, selectedDate, today]);

  const goToday = () => {
    const t = todayStr();
    setWeekStart(startOfWeekStr(t));
    setSelectedDate(t);
  };
  const prev = () => setWeekStart((w) => addDaysStr(w, -7));
  const next = () => setWeekStart((w) => addDaysStr(w, 7));

  const rangeLabel = `Sem. ${dayNumLabel(weekStart)} – ${dayNumLabel(addDaysStr(weekStart, 6))}`;

  const closuresByDay = useMemo(() => {
    const map = {};
    for (const d of days) {
      map[d] = closures.filter((c) => c.start_date <= d && d <= c.end_date);
    }
    return map;
  }, [days, closures]);

  const confirmedCountByDay = useMemo(() => {
    const map = {};
    for (const d of days) map[d] = 0;
    for (const r of reservations) {
      if (r.status !== 'confirmed') continue;
      const key = parisDateKey(r.start_at);
      if (key in map) map[key] += 1;
    }
    return map;
  }, [days, reservations]);

  const dayReservations = useMemo(() => {
    return reservations
      .filter((r) => parisDateKey(r.start_at) === selectedDate)
      .filter((r) => spaceFilter === 'all' || String(r.space_id) === String(spaceFilter))
      .sort((a, b) => a.start_at.localeCompare(b.start_at));
  }, [reservations, selectedDate, spaceFilter]);

  const dayClosures = closuresByDay[selectedDate] || [];

  const getStatusBadge = (ev) => {
    if (ev.status === 'cancelled') {
      return (
        <span className="m-badge red">
          {ev.payment_status === 'refunded' ? 'Annulée · Remb.' : 'Annulée'}
        </span>
      );
    }
    if (ev.payment_status === 'refunded') {
      return <span className="m-badge amber">Remboursée</span>;
    }
    if (ev.was_moved) {
      return <span className="m-badge navy">Déplacée</span>;
    }
    return <span className="m-badge green">{eur(ev.price_cents)}</span>;
  };

  return (
    <>
      {/* Week Navigation */}
      <div className="m-week-nav">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" className="m-btn outline sm" onClick={prev} aria-label="Semaine précédente">
            ‹
          </button>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--m-navy)' }}>{rangeLabel}</span>
          <button type="button" className="m-btn outline sm" onClick={next} aria-label="Semaine suivante">
            ›
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button type="button" className="m-btn outline sm" onClick={goToday}>
            Aujourd&apos;hui
          </button>
          <DatePicker
            weekSelect
            permissive
            min=""
            value={weekStart}
            triggerLabel="Semaine…"
            onChange={(d) => {
              if (d) {
                setWeekStart(startOfWeekStr(d));
                setSelectedDate(d);
              }
            }}
          />
        </div>
      </div>

      {/* Quick Planning Actions */}
      <div className="m-chips-scroll" style={{ marginBottom: 10 }}>
        <button type="button" className="m-btn accent sm" onClick={() => setBooking({ date: selectedDate })}>
          <IconPlus size={14} /> Réserver
        </button>
        <button type="button" className="m-btn outline sm" onClick={() => setCart(true)}>
          <IconCreditCard size={14} /> Panier
        </button>
        <button type="button" className="m-btn outline sm" onClick={() => setShowClosures(true)}>
          <IconCalendarOff size={14} /> Fermetures
        </button>
      </div>

      {/* 7-day Tactile Strip */}
      <div className="m-week-strip">
        {days.map((d) => {
          const dayClos = closuresByDay[d] || [];
          const hasClosure = dayClos.some((c) => c.kind !== 'special_event');
          const count = confirmedCountByDay[d] || 0;
          const isActive = selectedDate === d;
          const isToday = d === today;
          return (
            <button
              key={d}
              type="button"
              className={`m-day-pill ${isActive ? 'active' : ''} ${hasClosure ? 'closed' : ''} ${isToday ? 'is-today' : ''}`}
              onClick={() => setSelectedDate(d)}
            >
              <span className="d-name">{weekdayLabel(d).replace('.', '')}</span>
              <span className="d-num">{Number(d.slice(8, 10))}</span>
              <span className="d-dots">
                {hasClosure ? (
                  <span className="d-dot" />
                ) : (
                  Array.from({ length: Math.min(3, count) }).map((_, i) => (
                    <span key={i} className="d-dot" />
                  ))
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Space Filter Chips */}
      <div className="m-chips-scroll">
        <button
          type="button"
          className={`m-chip ${spaceFilter === 'all' ? 'active' : ''}`}
          onClick={() => setSpaceFilter('all')}
        >
          Tous les espaces
        </button>
        {spaces.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`m-chip ${String(spaceFilter) === String(s.id) ? 'active' : ''}`}
            onClick={() => setSpaceFilter(String(s.id))}
          >
            <span className="m-space-dot" style={{ background: s.color }} />
            {s.name}
          </button>
        ))}
      </div>

      {/* Closure / Special Event Banner for selected day */}
      {dayClosures.length > 0 && (
        <div className="m-card" style={{ textAlign: 'center', padding: '16px 14px', marginBottom: 10 }}>
          {dayClosures.map((c) => (
            <div key={c.id} style={{ marginBottom: 6 }}>
              <span className={`m-badge ${c.kind === 'special_event' ? 'navy' : 'accent'}`}>
                {c.kind === 'special_event' ? 'Événement spécial' : 'Fermeture'}
                {c.reason ? ` · ${c.reason}` : ''}
              </span>
              <div style={{ fontSize: 11.5, color: 'var(--m-muted)', marginTop: 4 }}>
                {c.start_time && c.end_time ? `${c.start_time} – ${c.end_time}` : 'Journée complète'}
                {c.space_name ? ` · ${c.space_name}` : ''}
              </div>
            </div>
          ))}
          <button
            type="button"
            className="m-btn accent sm"
            style={{ marginTop: 6 }}
            onClick={() => setBooking({ date: selectedDate })}
          >
            <IconPlus size={14} /> Réserver sur ce jour
          </button>
        </div>
      )}

      {/* Chronological Day Cards */}
      {dayReservations.length === 0 ? (
        dayClosures.length === 0 && (
          <div className="m-card" style={{ textAlign: 'center', padding: '26px 14px' }}>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--m-navy)' }}>
              Aucune réservation ce jour
            </div>
            <p style={{ fontSize: 12, color: 'var(--m-muted)', margin: '6px 0 14px' }}>
              Appuyez sur Réserver pour poser un créneau pour un membre.
            </p>
            <button
              type="button"
              className="m-btn accent sm"
              onClick={() => setBooking({ date: selectedDate })}
            >
              <IconPlus size={14} /> Nouvelle réservation
            </button>
          </div>
        )
      ) : (
        dayReservations.map((r) => (
          <div
            key={r.id}
            className="m-arrival-card"
            style={{ borderLeft: `4px solid ${r.space_color || 'var(--m-navy)'}` }}
            onClick={() => setSelected(r)}
          >
            <div className="m-arrival-top">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--m-navy)' }}>
                  {r.space_name}{r.seats > 1 ? ` · ${r.seats} places` : ''}
                </div>
                <div style={{ fontSize: 12, color: 'var(--m-muted)', display: 'flex', alignItems: 'center', gap: 5, marginTop: 2 }}>
                  <span>{r.member_name}</span>
                  {r.note && <IconFileText size={12} />}
                </div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div className="m-arrival-time">
                  {fmtTime(r.start_at)}–{fmtTime(r.end_at)}
                </div>
                <div style={{ marginTop: 5 }}>
                  {getStatusBadge(r)}
                </div>
              </div>
            </div>
          </div>
        ))
      )}

      {selected && (
        <ReservationDetail
          reservation={selected}
          onClose={() => setSelected(null)}
          onChanged={(opts) => {
            load();
            if (!opts?.keepOpen) setSelected(null);
          }}
        />
      )}

      {booking && (
        <BookingModal
          mode="admin"
          initial={booking.date ? booking : undefined}
          onClose={() => setBooking(null)}
          onCreated={() => {
            setBooking(null);
            load();
          }}
        />
      )}

      {cart && (
        <AdminCartModal
          onClose={() => setCart(false)}
          onCreated={() => load()}
        />
      )}

      {showClosures && (
        <ClosuresModal
          onClose={() => setShowClosures(false)}
          onChanged={() => load()}
        />
      )}
    </>
  );
}
