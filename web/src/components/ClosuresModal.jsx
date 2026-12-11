import { useEffect, useState, useCallback, useMemo } from 'react';
import { api, msg } from '../api.js';
import { todayStr } from '../time.js';
import { IconCalendarOff, IconMail, IconTrash, IconX } from './Icons.jsx';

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

const TIME_PRESETS = {
  full: { label: 'Journée complète', start: null, end: null },
  morning: { label: 'Matin (08h30 – 14h00)', start: '08:30', end: '14:00' },
  afternoon: { label: 'Après-midi (14h00 – 19h30)', start: '14:00', end: '19:30' },
  custom: { label: 'Horaires personnalisés', start: '09:00', end: '12:00' },
};

const SUB_FILTERS = [
  { value: 'all', label: 'Tous les membres' },
  { value: 'subscribed', label: 'Abonnés actifs' },
  { value: 'essentiel', label: 'Essentiel' },
  { value: 'confort', label: 'Confort' },
  { value: 'premium', label: 'Premium' },
  { value: 'none', label: 'Sans abonnement' },
];

const escHtml = (s) => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const textToHtml = (txt) => txt
  .split(/\n{2,}/)
  .map((p) => `<p>${escHtml(p.trim()).replace(/\n/g, '<br>')}</p>`)
  .join('');

export default function ClosuresModal({ onClose, onChanged }) {
  const today = todayStr();
  const [kind, setKind] = useState('closure'); // 'closure' | 'special_event'
  const [mode, setMode] = useState('single'); // 'single' | 'range'
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [timeMode, setTimeMode] = useState('full'); // 'full' | 'morning' | 'afternoon' | 'custom'
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('12:00');
  const [spaceId, setSpaceId] = useState('');
  const [reason, setReason] = useState('');

  // E-mail pour événement spécial
  const [sendEmail, setSendEmail] = useState(false);
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [subFilter, setSubFilter] = useState('all');
  const [memberSearch, setMemberSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => new Set());

  const [spaces, setSpaces] = useState([]);
  const [members, setMembers] = useState([]);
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

  useEffect(() => {
    load();
    api.get('/spaces').then((r) => setSpaces(r.spaces || [])).catch(() => {});
    api.get('/admin/members').then((r) => {
      const list = (r.members || []).filter((m) => m.role === 'member');
      setMembers(list);
    }).catch(() => {});
  }, [load]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return members.filter((m) => {
      const activeSub = m.subscription_status === 'active' && m.subscription_tier;
      if (subFilter === 'subscribed' && !activeSub) return false;
      if (subFilter === 'none' && activeSub) return false;
      if (['essentiel', 'confort', 'premium'].includes(subFilter) && (!activeSub || m.subscription_tier !== subFilter)) return false;
      if (q) {
        const hay = `${m.display_name || ''} ${m.email || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [members, subFilter, memberSearch]);

  const toggleMember = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const m of filteredMembers) next.add(m.id);
      return next;
    });
  };

  const clearAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const m of filteredMembers) next.delete(m.id);
      return next;
    });
  };

  const effectiveTimes = () => {
    if (timeMode === 'full') return { start_time: null, end_time: null };
    if (timeMode === 'morning') return { start_time: TIME_PRESETS.morning.start, end_time: TIME_PRESETS.morning.end };
    if (timeMode === 'afternoon') return { start_time: TIME_PRESETS.afternoon.start, end_time: TIME_PRESETS.afternoon.end };
    return { start_time: startTime || null, end_time: endTime || null };
  };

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
    const { start_time, end_time } = effectiveTimes();
    if (timeMode === 'custom' && (!start_time || !end_time || end_time <= start_time)) {
      setFeedback({ type: 'error', text: 'Veuillez indiquer une plage horaire valide (fin après début).' });
      return;
    }
    const targetIds = Array.from(selectedIds);
    if (kind === 'special_event' && sendEmail) {
      if (!targetIds.length) {
        setFeedback({ type: 'error', text: 'Sélectionnez au moins un membre destinataire pour l’e-mail.' });
        return;
      }
      if (!emailSubject.trim() || !emailBody.trim()) {
        setFeedback({ type: 'error', text: 'Veuillez renseigner l’objet et le message de l’e-mail.' });
        return;
      }
    }

    setBusy(true);
    try {
      const r = await api.post('/admin/closures', {
        start_date: startDate,
        end_date: effectiveEnd,
        kind,
        start_time,
        end_time,
        space_id: kind === 'special_event' && spaceId ? Number(spaceId) : null,
        reason: reason.trim() || null,
      });
      const conflicts = Number(r.conflicting_reservations) || 0;
      const baseLabel = kind === 'special_event' ? 'Événement spécial enregistré.' : 'Fermeture enregistrée.';
      let emailInfo = '';
      if (kind === 'special_event' && sendEmail && targetIds.length) {
        try {
          const er = await api.post('/admin/email/send', {
            subject: emailSubject.trim(),
            body_html: textToHtml(emailBody.trim()),
            target: { type: 'users', user_ids: targetIds },
          });
          emailInfo = ` E-mail envoyé à ${er.sent} membre(s)${er.skipped ? ` (${er.skipped} désinscrit(s))` : ''}.`;
        } catch (err) {
          emailInfo = ` Échec envoi e-mail : ${msg(err.code)}.`;
        }
      }
      setFeedback(
        conflicts > 0
          ? {
              type: 'warn',
              text: `${baseLabel} Attention : ${conflicts} réservation${conflicts > 1 ? 's' : ''} confirmée${conflicts > 1 ? 's' : ''} existe${conflicts > 1 ? 'nt' : ''} déjà sur ce créneau.${emailInfo}`,
            }
          : { type: 'ok', text: `${baseLabel}${emailInfo}` }
      );
      setReason('');
      setSendEmail(false);
      setEmailSubject('');
      setEmailBody('');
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
      setFeedback({ type: 'ok', text: 'Élément supprimé.' });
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
      <div className="modal" style={{ maxWidth: 620, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="flex-between" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IconCalendarOff size={20} /> Fermetures & événements spéciaux
          </h2>
          <button type="button" className="outline small" onClick={onClose} aria-label="Fermer">
            <IconX size={16} />
          </button>
        </div>

        <p className="subtitle" style={{ marginTop: 0 }}>
          Bloquez une journée, une demi-journée ou un créneau horaire pour fermer le coworking ou organiser un événement spécial.
        </p>

        <form onSubmit={submit} style={{ marginBottom: 18 }}>
          {/* Type : Fermeture vs Événement spécial */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`small ${kind === 'closure' ? '' : 'outline'}`}
              onClick={() => { setKind('closure'); setSpaceId(''); setSendEmail(false); }}
            >
              Fermeture
            </button>
            <button
              type="button"
              className={`small ${kind === 'special_event' ? '' : 'outline'}`}
              onClick={() => setKind('special_event')}
            >
              Événement spécial
            </button>
          </div>

          {/* Dates : Jour ponctuel vs Période */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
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

          {/* Créneau horaire / demi-journée */}
          <div style={{ display: 'grid', gridTemplateColumns: timeMode === 'custom' ? '1.3fr 1fr 1fr' : '1fr', gap: 10, marginBottom: 10 }}>
            <label>
              <span>Plage horaire</span>
              <select value={timeMode} onChange={(e) => setTimeMode(e.target.value)}>
                {Object.entries(TIME_PRESETS).map(([k, p]) => (
                  <option key={k} value={k}>{p.label}</option>
                ))}
              </select>
            </label>
            {timeMode === 'custom' && (
              <>
                <label>
                  <span>De</span>
                  <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
                </label>
                <label>
                  <span>À</span>
                  <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />
                </label>
              </>
            )}
          </div>

          {/* Salle concernée (pour événement spécial) */}
          {kind === 'special_event' && (
            <label style={{ display: 'block', marginBottom: 10 }}>
              <span>Espace concerné</span>
              <select value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
                <option value="">Tout le coworking</option>
                {spaces.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>
          )}

          <label style={{ display: 'block', marginBottom: 12 }}>
            <span>{kind === 'special_event' ? 'Nom / motif de l’événement' : 'Motif (optionnel)'}</span>
            <input
              type="text"
              maxLength={120}
              placeholder={kind === 'special_event' ? 'Ex. : Rencontre professionnelle, atelier…' : 'Ex. : Congés, impératif personnel…'}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          {/* Envoi d'e-mail pour événement spécial */}
          {kind === 'special_event' && (
            <div className="card" style={{ padding: 12, marginBottom: 12, background: 'rgba(64, 86, 106, 0.04)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, margin: 0 }}>
                <input
                  type="checkbox"
                  checked={sendEmail}
                  onChange={(e) => setSendEmail(e.target.checked)}
                />
                <IconMail size={15} />
                <span>Envoyer un e-mail aux membres concernés</span>
              </label>

              {sendEmail && (
                <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <label>
                    <span>Objet de l’e-mail</span>
                    <input
                      type="text"
                      placeholder="Ex. : Rencontre professionnelle chez Cazalia"
                      value={emailSubject}
                      onChange={(e) => setEmailSubject(e.target.value)}
                    />
                  </label>
                  <label>
                    <span>Message (vous pouvez utiliser {'{{first_name}}'})</span>
                    <textarea
                      rows={3}
                      placeholder="Bonjour {{first_name}}, nous organisons…"
                      value={emailBody}
                      onChange={(e) => setEmailBody(e.target.value)}
                    />
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <label>
                      <span>Filtrer par abonnement</span>
                      <select value={subFilter} onChange={(e) => setSubFilter(e.target.value)}>
                        {SUB_FILTERS.map((f) => (
                          <option key={f.value} value={f.value}>{f.label}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Rechercher un membre</span>
                      <input
                        type="text"
                        placeholder="Nom ou e-mail…"
                        value={memberSearch}
                        onChange={(e) => setMemberSearch(e.target.value)}
                      />
                    </label>
                  </div>

                  <div className="flex-between" style={{ fontSize: 12 }}>
                    <span className="muted">
                      {selectedIds.size} destinataire(s) sélectionné(s) · {filteredMembers.length} affiché(s)
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="outline small" onClick={selectAllFiltered}>Tout cocher</button>
                      <button type="button" className="outline small" onClick={clearAllFiltered}>Tout décocher</button>
                    </div>
                  </div>

                  <div style={{ maxHeight: 150, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 8, padding: 6, background: '#fff' }}>
                    {filteredMembers.length === 0 ? (
                      <p className="muted" style={{ margin: 6, fontSize: 12 }}>Aucun membre correspondant.</p>
                    ) : (
                      filteredMembers.map((m) => (
                        <label
                          key={m.id}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                            padding: '4px 6px', fontSize: 12.5, cursor: 'pointer', margin: 0,
                          }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <input
                              type="checkbox"
                              checked={selectedIds.has(m.id)}
                              onChange={() => toggleMember(m.id)}
                            />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {m.display_name} <span className="muted">({m.email})</span>
                            </span>
                          </span>
                          {m.subscription_status === 'active' && m.subscription_tier && (
                            <span className="badge" style={{ fontSize: 10 }}>{m.subscription_tier}</span>
                          )}
                        </label>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          <button type="submit" disabled={busy}>
            {busy
              ? 'Enregistrement…'
              : kind === 'special_event'
                ? 'Enregistrer l’événement spécial'
                : 'Enregistrer la fermeture'}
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
          <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Fermetures & événements enregistrés</h3>
          {loading ? (
            <p className="muted">Chargement…</p>
          ) : closures.length === 0 ? (
            <p className="muted">Aucune fermeture ni événement enregistré.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
              {closures.map((c) => {
                const st = statusOf(c);
                const sameDay = c.start_date === c.end_date;
                const isEvent = c.kind === 'special_event';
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
                      <div style={{ fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="badge" style={{
                          fontSize: 10,
                          background: isEvent ? 'rgba(64, 86, 106, 0.14)' : 'rgba(184, 95, 62, 0.14)',
                          color: isEvent ? 'var(--navy-2)' : 'var(--accent)',
                        }}>
                          {isEvent ? 'Événement' : 'Fermeture'}
                        </span>
                        <span>
                          {sameDay ? fmtDate(c.start_date) : `Du ${fmtDate(c.start_date)} au ${fmtDate(c.end_date)}`}
                        </span>
                        {c.start_time && c.end_time && (
                          <span className="muted" style={{ fontWeight: 500 }}>
                            · {c.start_time}–{c.end_time}
                          </span>
                        )}
                      </div>
                      <div className="muted" style={{ fontSize: 12, display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                        <span>{st.label}</span>
                        {c.space_name && <span>· {c.space_name}</span>}
                        {c.reason && <span>· {c.reason}</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="outline small"
                      onClick={() => remove(c.id)}
                      disabled={busy}
                      title="Supprimer"
                      aria-label="Supprimer"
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
