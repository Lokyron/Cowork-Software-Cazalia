import { useEffect, useState, useCallback } from 'react';
import { api, msg } from '../api.js';
import { todayStr } from '../time.js';
import { IconCalendarOff, IconTrash, IconX } from './Icons.jsx';

const fmtDate = (iso) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('fr-FR', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
};

export default function ClosuresModal({ onClose, onChanged }) {
  const today = todayStr();
  const [mode, setMode] = useState('single'); // 'single' | 'range'
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [reason, setReason] = useState('');
  const [closures, setClosures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/admin/closures');
      setClosures(r.closures || []);
    } catch (err) {
      setFeedback({ type: 'error', text: msg(err.code) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);
    if (!startDate) {
      setFeedback({ type: 'error', text: 'Veuillez choisir une date.' });
      return;
    }
    const effectiveEnd = mode === 'range' ? (endDate || startDate) : startDate;
    if (effectiveEnd < startDate) {
      setFeedback({ type: 'error', text: 'La date de fin doit être postérieure ou égale à la date de début.' });
      return;
    }
    setBusy(true);
    try {
      const r = await api.post('/admin/closures', {
        start_date: startDate,
        end_date: effectiveEnd,
        reason: reason.trim() || null,
      });
      const conflicts = Number(r.conflicting_reservations) || 0;
      setFeedback(
        conflicts > 0
          ? {
              type: 'warn',
              text: `Fermeture enregistrée. Attention : ${conflicts} réservation${conflicts > 1 ? 's' : ''} confirmée${conflicts > 1 ? 's' : ''} existe${conflicts > 1 ? 'nt' : ''} déjà sur cette période.`,
            }
          : { type: 'ok', text: 'Fermeture enregistrée.' }
      );
      setReason('');
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback({ type: 'error', text: msg(err.code) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      await api.del(`/admin/closures/${id}`);
      setFeedback({ type: 'ok', text: 'Fermeture supprimée.' });
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback({ type: 'error', text: msg(err.code) });
    } finally {
      setBusy(false);
    }
  };

  const statusOf = (c) => {
    if (c.end_date < today) return { label: 'Passée', cls: 'muted' };
    if (c.start_date <= today && today <= c.end_date) return { label: 'En cours', cls: 'warn' };
    return { label: 'À venir', cls: 'ok' };
  };

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="flex-between" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IconCalendarOff size={20} /> Fermetures exceptionnelles
          </h2>
          <button type="button" className="outline small" onClick={onClose} aria-label="Fermer">
            <IconX size={16} />
          </button>
        </div>

        <p className="subtitle" style={{ marginTop: 0 }}>
          Bloquez des jours ponctuels ou une période définie sur le planning. Les clients ne pourront plus réserver sur ces dates.
        </p>

        <form onSubmit={submit} style={{ marginBottom: 18 }}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <button
              type="button"
              className={`small ${mode === 'single' ? '' : 'outline'}`}
              onClick={() => { setMode('single'); setEndDate(startDate); }}
            >
              Jour ponctuel
            </button>
            <button
              type="button"
              className={`small ${mode === 'range' ? '' : 'outline'}`}
              onClick={() => { setMode('range'); if (endDate < startDate) setEndDate(startDate); }}
            >
              Période définie
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: mode === 'range' ? '1fr 1fr' : '1fr', gap: 10, marginBottom: 10 }}>
            <label>
              <span>{mode === 'range' ? 'Du' : 'Date'}</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  const v = e.target.value;
                  setStartDate(v);
                  if (mode === 'single' || endDate < v) setEndDate(v);
                }}
                required
              />
            </label>
            {mode === 'range' && (
              <label>
                <span>Au (inclus)</span>
                <input
                  type="date"
                  value={endDate}
                  min={startDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                />
              </label>
            )}
          </div>

          <label style={{ display: 'block', marginBottom: 12 }}>
            <span>Motif (optionnel)</span>
            <input
              type="text"
              maxLength={120}
              placeholder="Ex. : Congés, impératif personnel…"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          <button type="submit" disabled={busy}>
            {busy ? 'Enregistrement…' : 'Enregistrer la fermeture'}
          </button>
        </form>

        {feedback && (
          <div
            className={`alert ${feedback.type === 'ok' ? 'ok' : feedback.type === 'warn' ? 'warn' : 'error'}`}
            style={{ marginBottom: 14 }}
          >
            {feedback.text}
          </div>
        )}

        <div>
          <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Fermetures enregistrées</h3>
          {loading ? (
            <p className="muted">Chargement…</p>
          ) : closures.length === 0 ? (
            <p className="muted">Aucune fermeture exceptionnelle enregistrée.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
              {closures.map((c) => {
                const st = statusOf(c);
                const sameDay = c.start_date === c.end_date;
                return (
                  <div
                    key={c.id}
                    className="card"
                    style={{
                      padding: '10px 12px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {sameDay ? fmtDate(c.start_date) : `Du ${fmtDate(c.start_date)} au ${fmtDate(c.end_date)}`}
                      </div>
                      <div className="muted" style={{ fontSize: 12, display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                        <span>{st.label}</span>
                        {c.reason && <span>· {c.reason}</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="outline small"
                      onClick={() => remove(c.id)}
                      disabled={busy}
                      title="Supprimer cette fermeture"
                      aria-label="Supprimer cette fermeture"
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
