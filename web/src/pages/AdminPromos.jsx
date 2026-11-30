import { useEffect, useState, useCallback } from 'react';
import { api, msg } from '../api.js';
import { toDate, parisDateKey, parisMinutes } from '../time.js';

const SPACE_OPTIONS = [
  { value: 'open_space', label: 'Open Space' },
  { value: 'meeting_room', label: 'Salle de réunion' },
  { value: 'private_office', label: 'Bureau privé' },
];
const SPACE_LABELS = Object.fromEntries(SPACE_OPTIONS.map((o) => [o.value, o.label]));

const DURATION_OPTIONS = [
  { value: 'hour', label: 'Heure' },
  { value: 'half_day', label: 'Demi-journée' },
  { value: 'full_day', label: 'Journée' },
];
const DURATION_LABELS = Object.fromEntries(DURATION_OPTIONS.map((o) => [o.value, o.label]));

const eur = (cents) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

const fmtReduction = (p) => (
  p.discount_type === 'percentage'
    ? `−${p.discount_value} %`
    : `−${eur(p.discount_value)}`
);

const shortDayFmt = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  day: '2-digit',
  month: 'short',
  year: '2-digit',
});

function promoIsoToDateInput(iso, isUntil = false) {
  if (!iso) return '';
  const d = toDate(iso);
  if (Number.isNaN(d.getTime())) return '';
  // Le serveur stocke valid_until (date seule) à 24:00 Paris (= 00:00 du lendemain).
  // On recule d'1 ms pour retrouver le jour inclusif saisi dans <input type="date">.
  const effective = isUntil && parisMinutes(iso) === 0 ? new Date(d.getTime() - 1) : d;
  return parisDateKey(effective);
}

function fmtPromoBound(iso, isUntil = false) {
  if (!iso) return null;
  const d = toDate(iso);
  if (Number.isNaN(d.getTime())) return null;
  const effective = isUntil && parisMinutes(iso) === 0 ? new Date(d.getTime() - 1) : d;
  return shortDayFmt.format(effective);
}

function fmtValidity(p) {
  const from = fmtPromoBound(p.valid_from, false);
  const until = fmtPromoBound(p.valid_until, true);
  if (!from && !until) return 'Illimitée';
  if (from && until) return from === until ? `Le ${from}` : `${from} → ${until}`;
  if (from) return `Dès le ${from}`;
  return `Jusqu’au ${until}`;
}

const EMPTY_FORM = {
  code: '',
  discount_type: 'percentage',
  discount_value: '20',
  applicable_spaces: [],
  applicable_durations: [],
  stackable_with_subscription: false,
  valid_from: '',
  valid_until: '',
  max_total_uses: '',
  max_uses_per_user: '',
  is_active: true,
};

function formFromPromo(p) {
  return {
    code: p.code || '',
    discount_type: p.discount_type || 'percentage',
    discount_value: p.discount_type === 'fixed_amount'
      ? String(p.discount_value / 100)
      : String(p.discount_value ?? ''),
    applicable_spaces: Array.isArray(p.applicable_spaces) ? p.applicable_spaces : [],
    applicable_durations: Array.isArray(p.applicable_durations) ? p.applicable_durations : [],
    stackable_with_subscription: Boolean(p.stackable_with_subscription),
    valid_from: promoIsoToDateInput(p.valid_from, false),
    valid_until: promoIsoToDateInput(p.valid_until, true),
    max_total_uses: p.max_total_uses != null ? String(p.max_total_uses) : '',
    max_uses_per_user: p.max_uses_per_user != null ? String(p.max_uses_per_user) : '',
    is_active: p.is_active !== false,
  };
}

export default function AdminPromos() {
  const [promos, setPromos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState(null);
  const [togglingId, setTogglingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingPromo, setEditingPromo] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/admin/promos');
      setPromos(r.promos || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.serverMessage || msg(err.code) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const closeModal = useCallback(() => {
    if (saving) return;
    setModalOpen(false);
    setEditingPromo(null);
    setFormError(null);
  }, [saving]);

  useEffect(() => {
    if (!modalOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeModal(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen, closeModal]);

  const openCreate = () => {
    setEditingPromo(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (p) => {
    setEditingPromo(p);
    setForm(formFromPromo(p));
    setFormError(null);
    setModalOpen(true);
  };

  const toggleArrayValue = (key, val) => {
    setForm((f) => {
      const exists = f[key].includes(val);
      return {
        ...f,
        [key]: exists ? f[key].filter((item) => item !== val) : [...f[key], val],
      };
    });
  };

  const handleToggleActive = async (p) => {
    setTogglingId(p.id);
    setFeedback(null);
    try {
      const res = await api.patch(`/admin/promos/${p.id}`, { is_active: !p.is_active });
      const updated = res?.promo;
      setPromos((list) => list.map((item) => (
        item.id === p.id ? (updated || { ...item, is_active: !p.is_active }) : item
      )));
    } catch (err) {
      setFeedback({ type: 'error', text: err.serverMessage || msg(err.code) });
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (p) => {
    if (!window.confirm(`Supprimer définitivement le code promo « ${p.code} » ?`)) return;
    setDeletingId(p.id);
    setFeedback(null);
    try {
      await api.del(`/admin/promos/${p.id}`);
      setPromos((list) => list.filter((item) => item.id !== p.id));
      setFeedback({ type: 'ok', text: `Code promo « ${p.code} » supprimé.` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.serverMessage || msg(err.code) });
    } finally {
      setDeletingId(null);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);

    const code = form.code.trim().toUpperCase();
    if (!code || code.length > 64) {
      return setFormError('Le code promo est requis (1 à 64 caractères).');
    }

    const rawNum = Number(form.discount_value);
    if (!Number.isFinite(rawNum) || rawNum <= 0) {
      return setFormError('La valeur de réduction doit être strictement positive.');
    }

    let discountValue;
    if (form.discount_type === 'percentage') {
      if (!Number.isInteger(rawNum) || rawNum < 1 || rawNum > 100) {
        return setFormError('Un pourcentage de réduction doit être un entier entre 1 et 100.');
      }
      discountValue = rawNum;
    } else {
      discountValue = Math.round(rawNum * 100);
      if (discountValue < 1) {
        return setFormError('Le montant fixe doit être d’au moins 0,01 €.');
      }
    }

    if (form.valid_from && form.valid_until && form.valid_until < form.valid_from) {
      return setFormError('La date de fin doit être postérieure ou égale à la date de début.');
    }

    const maxTotal = form.max_total_uses === '' ? null : Number(form.max_total_uses);
    if (maxTotal !== null && (!Number.isInteger(maxTotal) || maxTotal < 1)) {
      return setFormError('Le nombre maximal d’utilisations doit être un entier positif.');
    }

    const maxPerUser = form.max_uses_per_user === '' ? null : Number(form.max_uses_per_user);
    if (maxPerUser !== null && (!Number.isInteger(maxPerUser) || maxPerUser < 1)) {
      return setFormError('La limite par personne doit être un entier positif.');
    }

    const payload = {
      code,
      discount_type: form.discount_type,
      discount_value: discountValue,
      applicable_spaces: form.applicable_spaces.length > 0 ? form.applicable_spaces : null,
      applicable_durations: form.applicable_durations.length > 0 ? form.applicable_durations : null,
      stackable_with_subscription: form.stackable_with_subscription,
      valid_from: form.valid_from || null,
      valid_until: form.valid_until || null,
      max_total_uses: maxTotal,
      max_uses_per_user: maxPerUser,
      is_active: form.is_active,
    };

    setSaving(true);
    try {
      if (editingPromo) {
        await api.patch(`/admin/promos/${editingPromo.id}`, payload);
        setFeedback({ type: 'ok', text: `Code promo « ${code} » mis à jour.` });
      } else {
        await api.post('/admin/promos', payload);
        setFeedback({ type: 'ok', text: `Code promo « ${code} » créé.` });
      }
      setModalOpen(false);
      setEditingPromo(null);
      await load();
    } catch (err) {
      setFormError(err.serverMessage || msg(err.code));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="flex-between" style={{ marginBottom: 6 }}>
        <div>
          <h1>Codes promo</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Créez et gérez les codes promotionnels applicables dans le panier de réservation.
          </p>
        </div>
        <button type="button" className="btn" onClick={openCreate}>
          + Nouveau code promo
        </button>
      </div>

      {feedback && (
        <div className={`alert ${feedback.type === 'ok' ? 'ok' : 'error'}`} style={{ marginTop: 16 }}>
          {feedback.text}
        </div>
      )}

      <div className="card" style={{ marginTop: 20 }}>
        {loading && !promos.length ? (
          <p className="muted" style={{ margin: 0 }}>Chargement des codes promo…</p>
        ) : !promos.length ? (
          <p className="muted" style={{ margin: 0 }}>
            Aucun code promo configuré pour le moment. Cliquez sur « + Nouveau code promo » pour en créer un.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Réduction</th>
                  <th>Espaces</th>
                  <th>Durées</th>
                  <th>Cumul abo.</th>
                  <th>Utilisations</th>
                  <th>Par pers.</th>
                  <th>Validité</th>
                  <th>État</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {promos.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <code className="voucher-code" style={{ fontSize: 13, padding: '2px 8px' }}>
                        {p.code}
                      </code>
                    </td>
                    <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{fmtReduction(p)}</td>
                    <td>
                      {!p.applicable_spaces?.length ? (
                        <span className="badge grey">Tous</span>
                      ) : (
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {p.applicable_spaces.map((s) => (
                            <span key={s} className="badge grey">{SPACE_LABELS[s] || s}</span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>
                      {!p.applicable_durations?.length ? (
                        <span className="badge grey">Toutes</span>
                      ) : (
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {p.applicable_durations.map((d) => (
                            <span key={d} className="badge grey">{DURATION_LABELS[d] || d}</span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>
                      <span className={`badge ${p.stackable_with_subscription ? 'green' : 'grey'}`}>
                        {p.stackable_with_subscription ? 'Oui' : 'Non'}
                      </span>
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {p.used_count ?? 0}
                      {p.max_total_uses != null ? ` / ${p.max_total_uses}` : ''}
                    </td>
                    <td>{p.max_uses_per_user ?? '∞'}</td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 13 }}>{fmtValidity(p)}</td>
                    <td>
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => handleToggleActive(p)}
                        disabled={togglingId === p.id}
                        title={p.is_active ? 'Cliquer pour désactiver' : 'Cliquer pour activer'}
                        style={{ padding: 0, border: 'none', background: 'transparent', boxShadow: 'none' }}
                      >
                        <span className={`badge ${p.is_active ? 'green' : 'grey'}`}>
                          {togglingId === p.id ? '…' : p.is_active ? 'Actif' : 'Inactif'}
                        </span>
                      </button>
                    </td>
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn outline small"
                          onClick={() => openEdit(p)}
                          disabled={deletingId === p.id}
                        >
                          Modifier
                        </button>
                        <button
                          type="button"
                          className="btn ghost small"
                          style={{ color: 'var(--red)', border: '1px solid rgba(190, 18, 60, 0.25)' }}
                          onClick={() => handleDelete(p)}
                          disabled={deletingId === p.id}
                        >
                          {deletingId === p.id ? '…' : 'Supprimer'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {modalOpen && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="flex-between" style={{ marginBottom: 14 }}>
              <h2 style={{ margin: 0 }}>
                {editingPromo ? `Modifier « ${editingPromo.code} »` : 'Nouveau code promo'}
              </h2>
              <button
                type="button"
                className="ghost small"
                style={{ color: 'var(--ink)', border: '1px solid var(--line)' }}
                onClick={closeModal}
                disabled={saving}
                aria-label="Fermer"
              >
                ✕
              </button>
            </div>

            {formError && <div className="alert error" style={{ marginTop: 0 }}>{formError}</div>}

            <form onSubmit={handleSubmit}>
              <div className="field">
                <label>Code promo</label>
                <input
                  type="text"
                  value={form.code}
                  onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
                  placeholder="Ex : BIENVENUE20"
                  maxLength={64}
                  style={{ textTransform: 'uppercase' }}
                  required
                />
              </div>

              <div className="row" style={{ marginBottom: 14 }}>
                <div className="field">
                  <label>Type de réduction</label>
                  <select
                    value={form.discount_type}
                    onChange={(e) => setForm((f) => ({ ...f, discount_type: e.target.value }))}
                  >
                    <option value="percentage">Pourcentage (%)</option>
                    <option value="fixed_amount">Montant fixe (€)</option>
                  </select>
                </div>
                <div className="field">
                  <label>
                    {form.discount_type === 'percentage' ? 'Pourcentage (1 à 100 %)' : 'Montant (€)'}
                  </label>
                  <input
                    type="number"
                    min={form.discount_type === 'percentage' ? '1' : '0.01'}
                    max={form.discount_type === 'percentage' ? '100' : undefined}
                    step={form.discount_type === 'percentage' ? '1' : '0.01'}
                    value={form.discount_value}
                    onChange={(e) => setForm((f) => ({ ...f, discount_value: e.target.value }))}
                    placeholder={form.discount_type === 'percentage' ? 'Ex : 20' : 'Ex : 10.00'}
                    required
                  />
                </div>
              </div>

              <div className="field">
                <label>
                  Espaces applicables{' '}
                  <span className="muted" style={{ fontWeight: 400 }}>(aucun coché = tous les espaces)</span>
                </label>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  {SPACE_OPTIONS.map((opt) => (
                    <label
                      key={opt.value}
                      style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 500, margin: 0, cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={form.applicable_spaces.includes(opt.value)}
                        onChange={() => toggleArrayValue('applicable_spaces', opt.value)}
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
              </div>

              <div className="field">
                <label>
                  Durées applicables{' '}
                  <span className="muted" style={{ fontWeight: 400 }}>(aucune cochée = toutes les durées)</span>
                </label>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  {DURATION_OPTIONS.map((opt) => (
                    <label
                      key={opt.value}
                      style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 500, margin: 0, cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={form.applicable_durations.includes(opt.value)}
                        onChange={() => toggleArrayValue('applicable_durations', opt.value)}
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
              </div>

              <div className="row" style={{ marginBottom: 14 }}>
                <div className="field">
                  <label>Valide à partir du <span className="muted" style={{ fontWeight: 400 }}>(optionnel)</span></label>
                  <input
                    type="date"
                    value={form.valid_from}
                    onChange={(e) => setForm((f) => ({ ...f, valid_from: e.target.value }))}
                  />
                </div>
                <div className="field">
                  <label>Valide jusqu’au <span className="muted" style={{ fontWeight: 400 }}>(optionnel)</span></label>
                  <input
                    type="date"
                    value={form.valid_until}
                    onChange={(e) => setForm((f) => ({ ...f, valid_until: e.target.value }))}
                  />
                </div>
              </div>

              <div className="row" style={{ marginBottom: 14 }}>
                <div className="field">
                  <label>Utilisations max (global) <span className="muted" style={{ fontWeight: 400 }}>(optionnel)</span></label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    placeholder="Illimité"
                    value={form.max_total_uses}
                    onChange={(e) => setForm((f) => ({ ...f, max_total_uses: e.target.value }))}
                  />
                </div>
                <div className="field">
                  <label>Max par personne <span className="muted" style={{ fontWeight: 400 }}>(optionnel)</span></label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    placeholder="Illimité"
                    value={form.max_uses_per_user}
                    onChange={(e) => setForm((f) => ({ ...f, max_uses_per_user: e.target.value }))}
                  />
                </div>
              </div>

              <div className="field" style={{ display: 'grid', gap: 8 }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, margin: 0, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={form.stackable_with_subscription}
                    onChange={(e) => setForm((f) => ({ ...f, stackable_with_subscription: e.target.checked }))}
                  />
                  Cumulable avec les avantages abonnés (ex : −50 % Confort)
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, margin: 0, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={form.is_active}
                    onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
                  />
                  Code actif
                </label>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 18 }}>
                <button type="submit" className="btn" disabled={saving}>
                  {saving ? 'Enregistrement…' : editingPromo ? 'Enregistrer les modifications' : 'Créer le code promo'}
                </button>
                <button type="button" className="btn outline" onClick={closeModal} disabled={saving}>
                  Annuler
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
