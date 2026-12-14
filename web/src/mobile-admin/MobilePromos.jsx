import { useEffect, useState, useCallback, useMemo } from 'react';
import { api, msg } from '../api.js';
import { toDate, parisDateKey, parisMinutes } from '../time.js';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconEdit,
  IconPlus,
  IconRefresh,
  IconSparkles,
  IconTag,
  IconTrash,
  IconX,
} from '../components/Icons.jsx';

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
    ? `-${p.discount_value} %`
    : `-${eur(p.discount_value)}`
);

const getPromoUses = (p) => Number(p.used_count ?? p.uses_count ?? 0);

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
  if (from && until) return from === until ? `Le ${from}` : `${from} -> ${until}`;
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

export default function MobilePromos() {
  const { toast } = useToast();
  const [promos, setPromos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('catalog'); // 'catalog' | 'stats'
  const [togglingId, setTogglingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingPromo, setEditingPromo] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);
  const saveAct = useActionState();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/admin/promos');
      setPromos(r.promos || []);
    } catch (err) {
      toast.error('Chargement impossible', err.serverMessage || msg(err.code));
      throw err;
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load().catch(() => {}); }, [load]);

  const closeSheet = useCallback(() => {
    if (saving) return;
    setSheetOpen(false);
    setEditingPromo(null);
    setFormError(null);
  }, [saving]);

  useEffect(() => {
    if (!sheetOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeSheet(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen, closeSheet]);

  const openCreate = () => {
    setEditingPromo(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setSheetOpen(true);
  };

  const openEdit = (p) => {
    setEditingPromo(p);
    setForm(formFromPromo(p));
    setFormError(null);
    setSheetOpen(true);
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
    try {
      const res = await api.patch(`/admin/promos/${p.id}`, { is_active: !p.is_active });
      const updated = res?.promo;
      setPromos((list) => list.map((item) => (
        item.id === p.id ? (updated || { ...item, is_active: !p.is_active }) : item
      )));
      toast.ok(!p.is_active ? 'Code activé' : 'Code désactivé', p.code);
    } catch (err) {
      toast.error('Mise à jour impossible', err.serverMessage || msg(err.code));
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = (p) => {
    if (!window.confirm(`Supprimer définitivement le code promo « ${p.code} » ?`)) return;
    return (async () => {
      setDeletingId(p.id);
      try {
        await api.del(`/admin/promos/${p.id}`);
        setPromos((list) => list.filter((item) => item.id !== p.id));
        toast.ok('Code promo supprimé', p.code);
      } catch (err) {
        toast.error('Suppression impossible', err.serverMessage || msg(err.code));
        throw err;
      } finally {
        setDeletingId(null);
      }
    })();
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
      await saveAct.run(async () => {
        if (editingPromo) {
          await api.patch(`/admin/promos/${editingPromo.id}`, payload);
          toast.ok('Code promo mis à jour', code);
        } else {
          await api.post('/admin/promos', payload);
          toast.ok('Code promo créé', code);
        }
        setSheetOpen(false);
        setEditingPromo(null);
        await load();
      });
    } catch (err) {
      const text = err.serverMessage || msg(err.code);
      setFormError(text);
      toast.error('Enregistrement impossible', text);
    } finally {
      setSaving(false);
    }
  };

  const stats = useMemo(() => {
    const activeCount = promos.filter((p) => p.is_active).length;
    const totalUses = promos.reduce((acc, p) => acc + getPromoUses(p), 0);
    const limitReachedCount = promos.filter(
      (p) => p.max_total_uses != null && getPromoUses(p) >= p.max_total_uses,
    ).length;
    const ranked = [...promos].sort((a, b) => getPromoUses(b) - getPromoUses(a));
    const topPromo = ranked[0] && getPromoUses(ranked[0]) > 0 ? ranked[0] : null;
    const maxUses = Math.max(1, ...ranked.map((p) => getPromoUses(p)));
    return { activeCount, totalUses, limitReachedCount, ranked, topPromo, maxUses };
  }, [promos]);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <ActionButton className="btn outline sm" onClick={load} disabled={loading} loadingLabel="…" successLabel="OK">
          <IconRefresh size={14} /> Actualiser
        </ActionButton>
        <button type="button" className="btn accent sm" onClick={openCreate}>
          <IconPlus size={14} /> Nouveau code
        </button>
      </div>

      <div className="segmented" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'catalog'}
          className={`seg-btn ${tab === 'catalog' ? 'active' : ''}`}
          onClick={() => setTab('catalog')}
        >
          Catalogue ({promos.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'stats'}
          className={`seg-btn ${tab === 'stats' ? 'active' : ''}`}
          onClick={() => setTab('stats')}
        >
          Statistiques
        </button>
      </div>

      {tab === 'catalog' ? (
        loading && !promos.length ? (
          <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>Chargement des codes promo…</div>
        ) : !promos.length ? (
          <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>
            Aucun code promo configuré pour le moment.
          </div>
        ) : (
          promos.map((p) => {
            const used = getPromoUses(p);
            const hasQuota = p.max_total_uses != null;
            const quotaPct = hasQuota && p.max_total_uses > 0
              ? Math.min(100, Math.round((used / p.max_total_uses) * 100))
              : 0;

            return (
              <div key={p.id} className="card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="mono" style={{ fontWeight: 700, fontSize: 14, color: 'var(--navy)' }}>
                      {p.code}
                    </span>
                    <span className="badge olive">{fmtReduction(p)}</span>
                  </div>
                  <button
                    type="button"
                    className={`switch ${p.is_active ? 'on' : ''}`}
                    onClick={() => handleToggleActive(p)}
                    disabled={togglingId === p.id}
                    aria-label={p.is_active ? 'Désactiver' : 'Activer'}
                  />
                </div>

                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 8 }}>
                  {!p.applicable_spaces?.length ? (
                    <span className="badge grey">Tous espaces</span>
                  ) : (
                    p.applicable_spaces.map((s) => (
                      <span key={s} className="badge grey">{SPACE_LABELS[s] || s}</span>
                    ))
                  )}
                  {!p.applicable_durations?.length ? (
                    <span className="badge grey">Toutes durées</span>
                  ) : (
                    p.applicable_durations.map((d) => (
                      <span key={d} className="badge grey">{DURATION_LABELS[d] || d}</span>
                    ))
                  )}
                  <span className={`badge ${p.stackable_with_subscription ? 'green' : 'grey'}`}>
                    {p.stackable_with_subscription ? 'Cumul abo : Oui' : 'Cumul abo : Non'}
                  </span>
                </div>

                <div style={{ marginTop: 9, fontSize: 11.5, color: 'var(--muted)', display: 'grid', gap: 3 }}>
                  <div>
                    Utilisations : <strong style={{ color: 'var(--ink)' }}>{used}{hasQuota ? ` / ${p.max_total_uses}` : ''}</strong>
                    {' · '}Par pers. : <strong style={{ color: 'var(--ink)' }}>{p.max_uses_per_user ?? '∞'}</strong>
                  </div>
                  {hasQuota && (
                    <div className="occ-track" style={{ marginTop: 2 }}>
                      <div
                        className="occ-fill"
                        style={{ width: `${quotaPct}%`, background: quotaPct >= 85 ? 'var(--amber)' : 'var(--navy-mid)' }}
                      />
                    </div>
                  )}
                  <div>Validité : {fmtValidity(p)}</div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: 8,
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: '1px solid var(--line)',
                  }}
                >
                  <button
                    type="button"
                    className="btn outline sm"
                    onClick={() => openEdit(p)}
                    disabled={deletingId === p.id}
                  >
                    <IconEdit size={13} /> Modifier
                  </button>
                  <ActionButton
                    className="btn danger sm"
                    onClick={() => handleDelete(p)}
                    disabled={deletingId === p.id}
                    loadingLabel="…"
                    successLabel="Supprimé"
                  >
                    <IconTrash size={13} /> Supprimer
                  </ActionButton>
                </div>
              </div>
            );
          })
        )
      ) : (
        <div>
          <div className="kpi-grid" style={{ marginBottom: 12 }}>
            <div className="kpi-card">
              <div className="kpi-top"><span>Codes actifs</span><IconCheckCircle size={15} /></div>
              <div className="kpi-val">{stats.activeCount}</div>
              <div className="kpi-sub">Sur {promos.length} code(s)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top"><span>Utilisations</span><IconTag size={15} /></div>
              <div className="kpi-val">{stats.totalUses}</div>
              <div className="kpi-sub">Toutes campagnes</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top"><span>Limite atteinte</span><IconAlertTriangle size={15} /></div>
              <div className="kpi-val">{stats.limitReachedCount}</div>
              <div className="kpi-sub">Quota épuisé</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top"><span>Top code</span><IconSparkles size={15} /></div>
              <div className="kpi-val" style={{ fontSize: stats.topPromo ? 16 : 22 }}>
                {stats.topPromo ? stats.topPromo.code : '—'}
              </div>
              <div className="kpi-sub">
                {stats.topPromo ? `${getPromoUses(stats.topPromo)} util.` : 'Aucune'}
              </div>
            </div>
          </div>

          <div className="card">
            <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--navy)', marginBottom: 10 }}>
              Classement des codes par utilisation
            </div>
            {!stats.ranked.length ? (
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>Aucun code promo disponible.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {stats.ranked.map((p) => {
                  const used = getPromoUses(p);
                  const pct = Math.round((used / stats.maxUses) * 100);
                  return (
                    <div key={p.id}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginBottom: 4 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className="mono" style={{ fontWeight: 700, color: 'var(--navy)' }}>{p.code}</span>
                          <span style={{ color: 'var(--muted)' }}>{fmtReduction(p)}</span>
                          {!p.is_active && <span className="badge grey">Inactif</span>}
                        </span>
                        <strong className="mono">
                          {used}{p.max_total_uses != null ? ` / ${p.max_total_uses}` : ''}
                        </strong>
                      </div>
                      <div className="occ-track">
                        <div className="occ-fill" style={{ width: `${pct}%`, background: 'var(--accent)' }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {sheetOpen && (
        <div className="sheet-backdrop open" onClick={closeSheet}>
          <div
            className="sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={editingPromo ? `Modifier ${editingPromo.code}` : 'Nouveau code promo'}
          >
            <div className="sheet-handle" />
            <div className="sheet-header">
              <h2>{editingPromo ? `Modifier « ${editingPromo.code} »` : 'Nouveau code promo'}</h2>
              <button type="button" className="icon-btn" onClick={closeSheet} disabled={saving} aria-label="Fermer">
                <IconX size={16} />
              </button>
            </div>
            <div className="sheet-body">
              {formError && (
                <div className="card" style={{ marginBottom: 12, borderLeft: '4px solid var(--red)', color: 'var(--red)', fontSize: 12.5 }}>
                  {formError}
                </div>
              )}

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

                <div className="row-2">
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
                    <label>{form.discount_type === 'percentage' ? 'Pourcentage (1–100 %)' : 'Montant (€)'}</label>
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
                  <label>Espaces applicables (aucun = tous)</label>
                  <div className="card" style={{ padding: 10, background: 'var(--surface-soft)', display: 'grid', gap: 7 }}>
                    {SPACE_OPTIONS.map((opt) => (
                      <label key={opt.value} style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0, fontWeight: 500, fontSize: 12.5, cursor: 'pointer' }}>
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
                  <label>Durées applicables (aucune = toutes)</label>
                  <div className="card" style={{ padding: 10, background: 'var(--surface-soft)', display: 'grid', gap: 7 }}>
                    {DURATION_OPTIONS.map((opt) => (
                      <label key={opt.value} style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0, fontWeight: 500, fontSize: 12.5, cursor: 'pointer' }}>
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

                <div className="row-2">
                  <div className="field">
                    <label>Valide à partir du</label>
                    <input
                      type="date"
                      value={form.valid_from}
                      onChange={(e) => setForm((f) => ({ ...f, valid_from: e.target.value }))}
                    />
                  </div>
                  <div className="field">
                    <label>Valide jusqu’au</label>
                    <input
                      type="date"
                      value={form.valid_until}
                      onChange={(e) => setForm((f) => ({ ...f, valid_until: e.target.value }))}
                    />
                  </div>
                </div>

                <div className="row-2">
                  <div className="field">
                    <label>Max global</label>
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
                    <label>Max / personne</label>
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

                <div className="card" style={{ marginBottom: 14, padding: 11, background: 'var(--surface-soft)', display: 'grid', gap: 8 }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, fontSize: 12.5, margin: 0, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={form.stackable_with_subscription}
                      onChange={(e) => setForm((f) => ({ ...f, stackable_with_subscription: e.target.checked }))}
                    />
                    Cumulable avec les avantages abonnés (ex : -50 % Confort)
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, fontSize: 12.5, margin: 0, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={form.is_active}
                      onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
                    />
                    Code actif
                  </label>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn outline" style={{ flex: 1 }} onClick={closeSheet} disabled={saving}>
                    Annuler
                  </button>
                  <ActionButton type="submit" className="btn accent" style={{ flex: 1 }} actionState={saveAct.state} disabled={saving} successLabel="Enregistré !">
                    {editingPromo ? 'Enregistrer' : 'Créer le code'}
                  </ActionButton>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
