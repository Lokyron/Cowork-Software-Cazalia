import { useEffect, useState, useCallback, useMemo } from 'react';
import { api, msg } from '../api.js';
import { todayStr } from '../time.js';
import DatePicker from './DatePicker.jsx';
import { IconCalendarOff, IconMail, IconSearch, IconTrash, IconX } from './Icons.jsx';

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

const TIME_PRESETS = [
  { key: 'full', label: 'Journée entière', start: null, end: null },
  { key: 'morning', label: 'Matin (08h30–14h)', start: '08:30', end: '14:00' },
  { key: 'afternoon', label: 'Après-midi (14h–19h30)', start: '14:00', end: '19:30' },
  { key: 'custom', label: 'Horaires précis', start: '09:00', end: '12:00' },
];

const SUB_FILTERS = [
  { value: 'all', label: 'Tous' },
  { value: 'subscribed', label: 'Abonnés' },
  { value: 'essentiel', label: 'Essentiel' },
  { value: 'confort', label: 'Confort' },
  { value: 'premium', label: 'Premium' },
  { value: 'none', label: 'Sans abo' },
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
  const [tab, setTab] = useState('create'); // 'create' | 'list'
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

  const [onlySelected, setOnlySelected] = useState(false);

  const initials = (name) => {
    const parts = String(name || '?').trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return String(name || '?').slice(0, 2).toUpperCase();
  };

  const subCounts = useMemo(() => {
    const counts = { all: members.length, subscribed: 0, essentiel: 0, confort: 0, premium: 0, none: 0 };
    for (const m of members) {
      const activeSub = m.subscription_status === 'active' && m.subscription_tier;
      if (activeSub) {
        counts.subscribed += 1;
        if (counts[m.subscription_tier] !== undefined) counts[m.subscription_tier] += 1;
      } else {
        counts.none += 1;
      }
    }
    return counts;
  }, [members]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return members.filter((m) => {
      if (onlySelected && !selectedIds.has(m.id)) return false;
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
  }, [members, subFilter, memberSearch, onlySelected, selectedIds]);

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
    const preset = TIME_PRESETS.find((p) => p.key === timeMode);
    if (timeMode !== 'custom' && preset) return { start_time: preset.start, end_time: preset.end };
    return { start_time: startTime || null, end_time: endTime || null };
  };

  const toggleSendEmail = (checked) => {
    setSendEmail(checked);
    if (checked && !emailSubject.trim() && !emailBody.trim()) {
      const title = reason.trim() || 'Événement spécial chez Cazalia';
      const dateStr = mode === 'range' && endDate > startDate
        ? `du ${fmtDate(startDate)} au ${fmtDate(endDate)}`
        : `le ${fmtDate(startDate)}`;
      const { start_time, end_time } = effectiveTimes();
      const timeStr = start_time && end_time ? ` de ${start_time} à ${end_time}` : '';
      const sp = spaces.find((s) => String(s.id) === String(spaceId));
      const spaceStr = sp ? ` (${sp.name})` : '';
      setEmailSubject(title);
      setEmailBody(
        `Bonjour {{first_name}},\n\nNous avons le plaisir de vous convier à : ${title}, prévu ${dateStr}${timeStr}${spaceStr}.\n\nÀ très bientôt chez Cazalia !`
      );
    }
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

  const isSpecial = kind === 'special_event';
  const wideModal = tab === 'create' && isSpecial && sendEmail;

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div
        className="modal"
        style={{
          maxWidth: wideModal ? 880 : 600,
          width: '94vw',
          maxHeight: '90vh',
          overflowY: 'auto',
          transition: 'max-width 0.18s ease',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex-between" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IconCalendarOff size={20} /> Fermetures & événements spéciaux
          </h2>
          <button type="button" className="outline small" onClick={onClose} aria-label="Fermer">
            <IconX size={16} />
          </button>
        </div>

        {/* Onglets Créer / Enregistrés */}
        <div className="crm-tabs" role="tablist" style={{ marginBottom: 14 }}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'create'}
            className={`crm-tab-btn ${tab === 'create' ? 'active' : ''}`}
            onClick={() => setTab('create')}
          >
            Nouvelle entrée
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'list'}
            className={`crm-tab-btn ${tab === 'list' ? 'active' : ''}`}
            onClick={() => setTab('list')}
          >
            Enregistrés ({closures.length})
          </button>
        </div>

        {feedback && (
          <div
            className={`alert ${feedback.type === 'ok' ? 'ok' : feedback.type === 'warn' ? 'warn' : 'error'}`}
            style={{ marginBottom: 14 }}
          >
            {feedback.text}
          </div>
        )}

        {tab === 'create' ? (
          <form onSubmit={submit}>
            <div className={wideModal ? 'closure-modal-grid' : undefined}>
              {/* Colonne paramètres */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* Type */}
                <div>
                  <span className="closure-label">Nature</span>
                  <div className="closure-seg">
                    <button
                      type="button"
                      className={`closure-seg-btn ${!isSpecial ? 'active' : ''}`}
                      onClick={() => { setKind('closure'); setSpaceId(''); setSendEmail(false); }}
                    >
                      Fermeture
                    </button>
                    <button
                      type="button"
                      className={`closure-seg-btn ${isSpecial ? 'active' : ''}`}
                      onClick={() => setKind('special_event')}
                    >
                      Événement spécial
                    </button>
                  </div>
                </div>

                {/* Dates */}
                <div>
                  <div className="flex-between" style={{ marginBottom: 6 }}>
                    <span className="closure-label" style={{ margin: 0 }}>Date(s)</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className={`crm-pill ${mode === 'single' ? 'active' : ''}`}
                        onClick={() => { setMode('single'); setEndDate(startDate); }}
                      >
                        Jour ponctuel
                      </button>
                      <button
                        type="button"
                        className={`crm-pill ${mode === 'range' ? 'active' : ''}`}
                        onClick={() => { setMode('range'); if (endDate < startDate) setEndDate(startDate); }}
                      >
                        Période
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: mode === 'range' ? '1fr 1fr' : '1fr', gap: 10 }}>
                    <DatePicker
                      label={mode === 'range' ? 'Du' : undefined}
                      permissive
                      min=""
                      value={startDate}
                      onChange={(v) => {
                        if (!v) return;
                        setStartDate(v);
                        if (mode === 'single' || endDate < v) setEndDate(v);
                      }}
                    />
                    {mode === 'range' && (
                      <DatePicker
                        label="Au (inclus)"
                        permissive
                        min={startDate}
                        value={endDate}
                        onChange={(v) => { if (v) setEndDate(v); }}
                      />
                    )}
                  </div>
                </div>

                {/* Plage horaire en pills */}
                <div>
                  <span className="closure-label">Plage horaire</span>
                  <div className="crm-pills">
                    {TIME_PRESETS.map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        className={`crm-pill ${timeMode === p.key ? 'active' : ''}`}
                        onClick={() => setTimeMode(p.key)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  {timeMode === 'custom' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 8 }}>
                      <label>
                        <span>De</span>
                        <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
                      </label>
                      <label>
                        <span>À</span>
                        <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />
                      </label>
                    </div>
                  )}
                </div>

                {/* Salle concernée (événement spécial) */}
                {isSpecial && (
                  <div>
                    <span className="closure-label">Espace bloqué pour l&apos;événement</span>
                    <div className="crm-pills">
                      <button
                        type="button"
                        className={`crm-pill ${spaceId === '' ? 'active' : ''}`}
                        onClick={() => setSpaceId('')}
                      >
                        Tout le coworking
                      </button>
                      {spaces.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className={`crm-pill ${String(spaceId) === String(s.id) ? 'active' : ''}`}
                          onClick={() => setSpaceId(String(s.id))}
                        >
                          {s.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Motif / nom */}
                <label style={{ display: 'block', margin: 0 }}>
                  <span>{isSpecial ? 'Titre de l’événement' : 'Motif (optionnel)'}</span>
                  <input
                    type="text"
                    maxLength={120}
                    placeholder={isSpecial ? 'Ex. : Rencontre professionnelle, atelier…' : 'Ex. : Congés, impératif personnel…'}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>

                {/* Toggle e-mail pour événement spécial */}
                {isSpecial && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sendEmail}
                    className={`closure-email-toggle ${sendEmail ? 'is-active' : ''}`}
                    onClick={() => toggleSendEmail(!sendEmail)}
                  >
                    <span className="closure-email-toggle-left">
                      <span className="closure-email-toggle-icon">
                        <IconMail size={16} />
                      </span>
                      <span>
                        <span className="closure-email-toggle-title">Inviter / prévenir par e-mail</span>
                        <span className="closure-email-toggle-sub">
                          {sendEmail
                            ? `${selectedIds.size} destinataire${selectedIds.size > 1 ? 's' : ''} sélectionné${selectedIds.size > 1 ? 's' : ''}`
                            : 'Envoyer un message ciblé aux membres'}
                        </span>
                      </span>
                    </span>
                    <span className={`closure-switch ${sendEmail ? 'is-on' : ''}`} aria-hidden="true">
                      <span className="closure-switch-thumb" />
                    </span>
                  </button>
                )}
              </div>

              {/* Colonne e-mail (affichée uniquement si événement spécial + e-mail activé) */}
              {wideModal && (
                <div className="closure-email-panel">
                  <div className="flex-between" style={{ marginBottom: 8 }}>
                    <strong style={{ fontSize: 13.5, color: 'var(--navy-2)' }}>E-mail aux membres</strong>
                    <span className="badge" style={{ background: 'rgba(184, 95, 62, 0.14)', color: 'var(--accent)' }}>
                      {selectedIds.size} destinataire{selectedIds.size > 1 ? 's' : ''}
                    </span>
                  </div>

                  <label style={{ marginBottom: 8 }}>
                    <span>Objet</span>
                    <input
                      type="text"
                      placeholder="Ex. : Rencontre professionnelle chez Cazalia"
                      value={emailSubject}
                      onChange={(e) => setEmailSubject(e.target.value)}
                    />
                  </label>

                  <label style={{ marginBottom: 10 }}>
                    <span>Message <span className="muted" style={{ fontWeight: 400 }}>(variable {'{{first_name}}'} disponible)</span></span>
                    <textarea
                      rows={4}
                      placeholder="Bonjour {{first_name}}, nous organisons…"
                      value={emailBody}
                      onChange={(e) => setEmailBody(e.target.value)}
                    />
                  </label>

                  <div style={{ marginBottom: 10 }}>
                    <div className="flex-between" style={{ marginBottom: 6 }}>
                      <span className="closure-label" style={{ margin: 0 }}>Destinataires</span>
                      <button
                        type="button"
                        className={`crm-pill ${onlySelected ? 'active' : ''}`}
                        onClick={() => setOnlySelected((v) => !v)}
                      >
                        Sélectionnés ({selectedIds.size})
                      </button>
                    </div>
                    <div className="crm-pills">
                      {SUB_FILTERS.map((f) => (
                        <button
                          key={f.value}
                          type="button"
                          className={`crm-pill ${subFilter === f.value ? 'active' : ''}`}
                          onClick={() => setSubFilter(f.value)}
                        >
                          {f.label} <span style={{ opacity: 0.7 }}>({subCounts[f.value] ?? 0})</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="closure-recipient-toolbar">
                    <div className="crm-search-box" style={{ minWidth: 160 }}>
                      <IconSearch size={14} className="crm-search-icon" />
                      <input
                        type="text"
                        placeholder="Rechercher par nom ou e-mail…"
                        value={memberSearch}
                        onChange={(e) => setMemberSearch(e.target.value)}
                        style={{ paddingTop: 7, paddingBottom: 7, fontSize: 12.5 }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="outline small" onClick={selectAllFiltered}>
                        Tout cocher
                      </button>
                      <button type="button" className="outline small" onClick={clearAllFiltered}>
                        Tout décocher
                      </button>
                    </div>
                  </div>

                  <div className="closure-recipient-list">
                    {filteredMembers.length === 0 ? (
                      <p className="muted" style={{ margin: 16, fontSize: 12.5, textAlign: 'center' }}>
                        {onlySelected ? 'Aucun membre sélectionné.' : 'Aucun membre correspondant.'}
                      </p>
                    ) : (
                      filteredMembers.map((m) => {
                        const checked = selectedIds.has(m.id);
                        const hasSub = m.subscription_status === 'active' && m.subscription_tier;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`closure-recipient-card ${checked ? 'is-selected' : ''}`}
                            onClick={() => toggleMember(m.id)}
                            aria-pressed={checked}
                          >
                            <span className={`closure-check ${checked ? 'is-checked' : ''}`}>
                              {checked && (
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M5 13l4 4L19 7" />
                                </svg>
                              )}
                            </span>
                            <span className="closure-avatar">{initials(m.display_name || m.email)}</span>
                            <span className="closure-recipient-info">
                              <span className="closure-recipient-name">{m.display_name || m.email}</span>
                              <span className="closure-recipient-email">{m.email}</span>
                            </span>
                            {hasSub && (
                              <span className="badge closure-sub-badge">{m.subscription_tier}</span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
              <button type="button" className="outline" onClick={onClose} disabled={busy}>
                Annuler
              </button>
              <button type="submit" disabled={busy}>
                {busy
                  ? 'Enregistrement…'
                  : isSpecial
                    ? (sendEmail ? 'Enregistrer et envoyer l’e-mail' : 'Enregistrer l’événement spécial')
                    : 'Enregistrer la fermeture'}
              </button>
            </div>
          </form>
        ) : (
          <div>
            {loading ? (
              <p className="muted">Chargement…</p>
            ) : closures.length === 0 ? (
              <p className="muted">Aucune fermeture ni événement enregistré.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 400, overflowY: 'auto' }}>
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
                            {isEvent ? 'Événement spécial' : 'Fermeture'}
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
        )}
      </div>
    </div>
  );
}
