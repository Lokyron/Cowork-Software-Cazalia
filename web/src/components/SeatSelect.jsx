import { useEffect, useState } from 'react';
import { seatsCount } from '../seatsLabel.js';

const MAX_SELECT_CAPACITY = 50;

/**
 * Sélecteur du nombre de places/postes pour un espace non exclusif.
 * Utilise un menu déroulant (1..capacity) jusqu'à 50 places pour éviter les
 * problèmes de saisie clavier sur mobile, et une saisie libre bornée au blur au-delà.
 */
export default function SeatSelect({ space, value, onChange, style }) {
  const cap = Math.max(1, Number(space?.capacity) || 1);
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  if (space?.privatizable) {
    return (
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} style={style}>
        <option value={1}>1 poste</option>
        <option value={cap}>Privatiser ({cap} postes)</option>
      </select>
    );
  }

  if (cap <= MAX_SELECT_CAPACITY) {
    return (
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} style={style}>
        {Array.from({ length: cap }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n}>{seatsCount(space, n)}</option>
        ))}
      </select>
    );
  }

  const commit = (raw) => {
    const parsed = parseInt(raw, 10);
    const clamped = Number.isFinite(parsed) ? Math.max(1, Math.min(cap, parsed)) : 1;
    setDraft(String(clamped));
    onChange(clamped);
  };

  return (
    <input
      type="number"
      inputMode="numeric"
      min={1}
      max={cap}
      value={draft}
      style={{ maxWidth: 100, ...style }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const parsed = parseInt(raw, 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= cap) {
          onChange(parsed);
        }
      }}
      onBlur={() => commit(draft)}
    />
  );
}
