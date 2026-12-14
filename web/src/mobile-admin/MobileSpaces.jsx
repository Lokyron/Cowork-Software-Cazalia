import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { api, msg } from '../api.js';
import { prepareImage } from '../lib/image.js';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconBuilding,
  IconCheckCircle,
  IconEdit,
  IconFileText,
  IconImage,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconUpload,
  IconUsers,
  IconX,
} from '../components/Icons.jsx';

const EMPTY = {
  name: '',
  kind: 'zone',
  category: '',
  online_bookable: false,
  quote_available: false,
  capacity: 8,
  exclusive: false,
  privatizable: false,
  price_per_hour: 7,
  price_half_day: '',
  price_day: '',
  color: '#1C3155',
  description: '',
  tagline: '',
  amenities: '',
  photo: null,
  position: 0,
  active: true,
};

const centsToEur = (c) => (c == null ? '' : String(c / 100));

const defaultModes = (category) => ({
  online_bookable: category === 'OPEN_SPACE' || category === 'MEETING_ROOM',
  quote_available: category === 'PRIVATE_OFFICE',
});

const CATEGORY_LABELS = {
  OPEN_SPACE: 'Open Space',
  MEETING_ROOM: 'Salle de réunion',
  PRIVATE_OFFICE: 'Bureau privé',
  CONFIDENTIAL: 'Confidentielle',
};

const FILTER_PILLS = [
  { key: 'ALL', label: 'Tous' },
  { key: 'OPEN_SPACE', label: 'Open Space' },
  { key: 'MEETING_ROOM', label: 'Salle de réunion' },
  { key: 'PRIVATE_OFFICE', label: 'Bureau privé' },
  { key: 'CONFIDENTIAL', label: 'Confidentielle' },
  { key: 'HIDDEN', label: 'Masqués' },
];

function formFromSpace(s) {
  return {
    name: s.name,
    kind: s.kind,
    category: s.category || '',
    online_bookable: !!s.online_bookable,
    quote_available: !!s.quote_available,
    capacity: s.capacity,
    exclusive: !!s.exclusive,
    privatizable: !!s.privatizable,
    price_per_hour: centsToEur(s.price_per_hour_cents),
    price_half_day: centsToEur(s.price_half_day_cents),
    price_day: centsToEur(s.price_day_cents),
    color: s.color || '#1C3155',
    description: s.description || '',
    tagline: s.tagline || '',
    amenities: s.amenities || '',
    photo: s.photo || null,
    position: s.position ?? 0,
    active: !!s.active,
  };
}

export default function MobileSpaces() {
  const { toast } = useToast();
  const [spaces, setSpaces] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [togglingId, setTogglingId] = useState(null);
  const saveAct = useActionState();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/admin/spaces');
      setSpaces(r.spaces || []);
    } catch (err) {
      toast.error('Chargement impossible', 'Impossible de charger les espaces.');
      throw err;
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load().catch(() => {}); }, [load]);

  const set = (k) => (e) => {
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
  };

  const setCategory = (e) => {
    const category = e.target.value;
    setForm((f) => ({
      ...f,
      category,
      ...defaultModes(category),
      ...(category === 'PRIVATE_OFFICE' ? { exclusive: true, privatizable: false } : {}),
    }));
  };

  const openNew = () => {
    setEditingId(null);
    setForm(EMPTY);
    setSheetOpen(true);
  };

  const startEdit = (s) => {
    setEditingId(s.id);
    setForm(formFromSpace(s));
    setSheetOpen(true);
  };

  const reset = useCallback(() => {
    setSheetOpen(false);
    setEditingId(null);
    setForm(EMPTY);
  }, []);

  useEffect(() => {
    if (!sheetOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') reset(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen, reset]);

  const toggleActive = async (s) => {
    if (togglingId) return;
    setTogglingId(s.id);
    const f = formFromSpace(s);
    const payload = {
      ...f,
      active: !s.active,
      capacity: Number(f.capacity),
      position: Number(f.position) || 0,
    };
    try {
      await api.put(`/admin/spaces/${s.id}`, payload);
      await load();
      toast.ok(!s.active ? `${s.name} activé` : `${s.name} masqué`);
    } catch {
      toast.error('Mise à jour impossible');
    } finally {
      setTogglingId(null);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    const payload = {
      ...form,
      capacity: Number(form.capacity),
      position: Number(form.position) || 0,
      price_per_hour: form.price_per_hour,
      price_half_day: form.price_half_day,
      price_day: form.price_day,
    };
    try {
      await saveAct.run(async () => {
        if (editingId) await api.put(`/admin/spaces/${editingId}`, payload);
        else await api.post('/admin/spaces', payload);
        reset();
        await load();
        toast.ok(editingId ? 'Espace mis à jour' : 'Espace créé');
      });
    } catch {
      toast.error("Échec de l'enregistrement");
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirm || deleting) return;
    setDeleting(true);
    try {
      await api.del(`/admin/spaces/${deleteConfirm.id}`);
      toast.ok('Espace déplacé dans la corbeille', deleteConfirm.name);
      if (editingId === deleteConfirm.id) reset();
      setDeleteConfirm(null);
      await load();
    } catch (err) {
      toast.error('Suppression impossible', msg(err.code, err.serverMessage));
    } finally {
      setDeleting(false);
    }
  };

  const stats = useMemo(() => {
    const active = spaces.filter((s) => s.active);
    const hidden = spaces.filter((s) => !s.active);
    const totalCapacity = active.reduce((acc, s) => acc + (Number(s.capacity) || 0), 0);
    const onlineCount = spaces.filter((s) => s.online_bookable).length;
    const quoteCount = spaces.filter((s) => s.quote_available).length;
    return {
      total: spaces.length,
      activeCount: active.length,
      hiddenCount: hidden.length,
      totalCapacity,
      onlineCount,
      quoteCount,
    };
  }, [spaces]);

  const filteredSpaces = useMemo(() => {
    if (categoryFilter === 'ALL') return spaces;
    if (categoryFilter === 'HIDDEN') return spaces.filter((s) => !s.active);
    return spaces.filter((s) => s.category === categoryFilter);
  }, [spaces, categoryFilter]);

  const countForPill = (key) => {
    if (key === 'ALL') return spaces.length;
    if (key === 'HIDDEN') return stats.hiddenCount;
    return spaces.filter((s) => s.category === key).length;
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <ActionButton className="btn outline sm" onClick={load} disabled={loading} loadingLabel="…" successLabel="OK">
          <IconRefresh size={14} /> Actualiser
        </ActionButton>
        <button type="button" className="btn accent sm" onClick={openNew}>
          <IconPlus size={14} /> Nouvel espace
        </button>
      </div>

      <div className="kpi-grid" style={{ marginBottom: 12 }}>
        <div className="kpi-card" onClick={() => setCategoryFilter('ALL')}>
          <div className="kpi-top"><span>Espaces</span><IconBuilding size={15} /></div>
          <div className="kpi-val">{stats.total}</div>
          <div className="kpi-sub">{stats.activeCount} actifs · {stats.hiddenCount} masqués</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span>Capacité</span><IconUsers size={15} /></div>
          <div className="kpi-val">{stats.totalCapacity}</div>
          <div className="kpi-sub">Places actives</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span>En ligne</span><IconCheckCircle size={15} /></div>
          <div className="kpi-val">{stats.onlineCount}</div>
          <div className="kpi-sub">Réservation directe</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span>Sur devis</span><IconFileText size={15} /></div>
          <div className="kpi-val">{stats.quoteCount}</div>
          <div className="kpi-sub">Offre personnalisée</div>
        </div>
      </div>

      <div className="chips-scroll">
        {FILTER_PILLS.map((pill) => (
          <button
            key={pill.key}
            type="button"
            className={`chip ${categoryFilter === pill.key ? 'active' : ''}`}
            onClick={() => setCategoryFilter(pill.key)}
          >
            {pill.label} ({countForPill(pill.key)})
          </button>
        ))}
      </div>

      {loading && !spaces.length ? (
        <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>Chargement des espaces…</div>
      ) : !filteredSpaces.length ? (
        <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>Aucun espace ne correspond à ce filtre.</div>
      ) : (
        filteredSpaces.map((s) => {
          const catLabel = CATEGORY_LABELS[s.category] || (s.kind === 'zone' ? 'Zone' : 'Salle');
          const capLabel = s.exclusive ? `${s.capacity} occ. max` : `${s.capacity} places`;
          const hourPrice = s.price_per_hour_cents != null ? `${centsToEur(s.price_per_hour_cents)} €` : '—';
          const halfPrice = s.price_half_day_cents != null ? `${centsToEur(s.price_half_day_cents)} €` : '—';
          const dayPrice = s.price_day_cents != null ? `${centsToEur(s.price_day_cents)} €` : '—';

          return (
            <div key={s.id} className="card" style={{ opacity: s.active ? 1 : 0.72 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  <span
                    className="space-dot"
                    style={{ background: s.color || '#1C3155', width: 12, height: 12 }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 14, color: 'var(--navy)' }}>{s.name}</strong>
                      <span className="badge grey">#{s.position ?? 0}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                      {catLabel} · {capLabel}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className={`switch ${s.active ? 'on' : ''}`}
                  onClick={() => toggleActive(s)}
                  disabled={togglingId === s.id}
                  aria-label={s.active ? 'Masquer' : 'Activer'}
                />
              </div>

              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 8 }}>
                {s.online_bookable && <span className="badge green">En ligne</span>}
                {s.quote_available && <span className="badge grey">Sur devis</span>}
                {s.exclusive && <span className="badge amber">Exclusif</span>}
                {s.privatizable && !s.exclusive && <span className="badge grey">Privatisable</span>}
                <span className={`badge ${s.active ? 'green' : 'grey'}`}>
                  {s.active ? 'Actif' : 'Masqué'}
                </span>
              </div>

              {s.tagline && (
                <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>
                  {s.tagline}
                </p>
              )}

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginTop: 10,
                  paddingTop: 10,
                  borderTop: '1px solid var(--line)',
                }}
              >
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--navy-mid)' }}>
                  {hourPrice}/h · {halfPrice}/½j · {dayPrice}/j
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {s.photo && (
                    <span style={{ color: 'var(--muted)', display: 'inline-flex', alignItems: 'center' }} title="Photo personnalisée">
                      <IconImage size={14} />
                    </span>
                  )}
                  <button type="button" className="btn outline sm" onClick={() => startEdit(s)}>
                    <IconEdit size={13} /> Modifier
                  </button>
                  <button
                    type="button"
                    className="btn danger sm"
                    onClick={() => setDeleteConfirm({ id: s.id, name: s.name })}
                    aria-label={`Supprimer ${s.name}`}
                  >
                    <IconTrash size={13} />
                  </button>
                </div>
              </div>
            </div>
          );
        })
      )}

      {sheetOpen && (
        <div className="sheet-backdrop open" onClick={reset}>
          <div
            className="sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={editingId ? "Modifier l'espace" : 'Nouvel espace'}
          >
            <div className="sheet-handle" />
            <div className="sheet-header">
              <h2>{editingId ? "Modifier l'espace" : 'Nouvel espace'}</h2>
              <button type="button" className="icon-btn" onClick={reset} aria-label="Fermer">
                <IconX size={16} />
              </button>
            </div>
            <div className="sheet-body">
              <form onSubmit={submit}>
                <div className="field">
                  <label>Nom</label>
                  <input value={form.name} onChange={set('name')} required />
                </div>

                <div className="row-2">
                  <div className="field">
                    <label>Type</label>
                    <select value={form.kind} onChange={set('kind')}>
                      <option value="zone">Zone (open-space)</option>
                      <option value="room">Salle</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>{form.exclusive ? 'Occupants max' : 'Capacité (places)'}</label>
                    <input type="number" min="1" value={form.capacity} onChange={set('capacity')} />
                  </div>
                </div>

                <div className="field">
                  <label>Catégorie (grille tarifaire)</label>
                  <select value={form.category} onChange={setCategory}>
                    <option value="">- Non catégorisé (aucune grille) -</option>
                    <option value="OPEN_SPACE">Open Space (½-journée / journée)</option>
                    <option value="MEETING_ROOM">Salle de réunion (heure / forfaits)</option>
                    <option value="CONFIDENTIAL">Salle confidentielle (libre-service)</option>
                    <option value="PRIVATE_OFFICE">Bureau privé (½-journée / journée)</option>
                  </select>
                </div>

                <div className="card" style={{ marginBottom: 12, padding: 12, background: 'var(--surface-soft)' }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, fontWeight: 500, marginBottom: 8, cursor: 'pointer' }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={form.online_bookable} onChange={set('online_bookable')} />
                    Réservable en ligne
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, fontWeight: 500, marginBottom: 8, cursor: 'pointer' }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={form.quote_available} onChange={set('quote_available')} />
                    Devis sur demande
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, fontWeight: 500, marginBottom: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={form.exclusive}
                      disabled={form.category === 'PRIVATE_OFFICE'}
                      onChange={set('exclusive')}
                    />
                    Réservation exclusive (tarif forfait)
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, fontWeight: 500, opacity: form.exclusive ? 0.5 : 1, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={form.privatizable}
                      disabled={form.exclusive}
                      onChange={set('privatizable')}
                    />
                    Option privatisation (toutes les places)
                  </label>
                </div>

                <div className="row-2">
                  <div className="field">
                    <label>{form.exclusive ? 'Tarif horaire € (forfait)' : 'Tarif horaire € (place)'}</label>
                    <input type="number" min="0" step="0.01" value={form.price_per_hour} onChange={set('price_per_hour')} />
                  </div>
                  <div className="field">
                    <label>Ordre (1, 2…)</label>
                    <input type="number" min="0" step="1" value={form.position} onChange={set('position')} />
                  </div>
                </div>

                <div className="row-2">
                  <div className="field">
                    <label>Forfait ½-journée €</label>
                    <input type="number" min="0" step="0.01" placeholder="vide = non proposé" value={form.price_half_day} onChange={set('price_half_day')} />
                  </div>
                  <div className="field">
                    <label>Forfait journée €</label>
                    <input type="number" min="0" step="0.01" placeholder="vide = non proposé" value={form.price_day} onChange={set('price_day')} />
                  </div>
                </div>

                <div className="field">
                  <label>Couleur</label>
                  <input type="color" value={form.color} onChange={set('color')} style={{ height: 40, padding: 4 }} />
                </div>

                <p style={{ fontSize: 11.5, color: 'var(--muted)', margin: '0 0 12px', lineHeight: 1.45 }}>
                  La réservation en ligne d&apos;un bureau privé exige un tarif demi-journée et/ou journée renseigné (&gt; 0).
                </p>

                <MobileSpacePhotoField
                  photo={form.photo}
                  onChange={(photo) => setForm((f) => ({ ...f, photo }))}
                  onError={(text) => toast.error('Envoi impossible', text)}
                />

                <div className="field">
                  <label>Phrase d&apos;accroche (landing)</label>
                  <input value={form.tagline} onChange={set('tagline')} placeholder="Ex. Jusqu'à 7 places sur ce créneau." />
                </div>

                <div className="field">
                  <label>Description (landing)</label>
                  <textarea rows={3} value={form.description} onChange={set('description')} placeholder="Descriptif de l'espace…" />
                </div>

                <div className="field">
                  <label>Prestations incluses (une par ligne)</label>
                  <textarea rows={3} value={form.amenities} onChange={set('amenities')} placeholder={'Wi-Fi fibre\nCafé à volonté\n…'} />
                </div>

                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, fontWeight: 600, marginBottom: 16, cursor: 'pointer' }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={form.active} onChange={set('active')} />
                  Actif (réservable)
                </label>

                <div style={{ display: 'flex', gap: 8 }}>
                  {editingId && (
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => setDeleteConfirm({ id: editingId, name: form.name || 'cet espace' })}
                      aria-label="Supprimer l'espace"
                    >
                      <IconTrash size={15} />
                    </button>
                  )}
                  <button type="button" className="btn outline" style={{ flex: 1 }} onClick={reset}>Annuler</button>
                  <ActionButton type="submit" className="btn accent" style={{ flex: 1 }} actionState={saveAct.state} successLabel="Enregistré !">
                    {editingId ? 'Enregistrer' : 'Créer'}
                  </ActionButton>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {deleteConfirm && (
        <div className="sheet-backdrop open" onClick={() => !deleting && setDeleteConfirm(null)}>
          <div
            className="sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Confirmer la suppression"
          >
            <div className="sheet-handle" />
            <div className="sheet-header">
              <h2>Supprimer cet espace ?</h2>
              <button type="button" className="icon-btn" disabled={deleting} onClick={() => setDeleteConfirm(null)} aria-label="Fermer">
                <IconX size={16} />
              </button>
            </div>
            <div className="sheet-body">
              <p style={{ fontSize: 13.5, color: 'var(--ink)', lineHeight: 1.5, marginTop: 0 }}>
                Êtes-vous sûr de vouloir supprimer <strong>{deleteConfirm.name}</strong> ?
                Il sera placé dans la <strong>Corbeille</strong> et pourra être restauré si besoin.
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                <button type="button" className="btn outline" style={{ flex: 1 }} disabled={deleting} onClick={() => setDeleteConfirm(null)}>
                  Non, annuler
                </button>
                <button type="button" className="btn danger" style={{ flex: 1 }} disabled={deleting} onClick={handleDelete}>
                  <IconTrash size={14} /> {deleting ? 'Suppression…' : 'Oui, supprimer'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MobileSpacePhotoField({ photo, onChange, onError }) {
  const [busy, setBusy] = useState(false);
  const input = useRef(null);

  const send = async (file) => {
    if (!file || !file.type?.startsWith('image/')) return;
    setBusy(true);
    try {
      const { blob, name } = await prepareImage(file);
      const up = await api.upload('/admin/media', blob, name);
      onChange(up.file);
    } catch (err) {
      onError(msg(err.code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field">
      <label>Photo (affichée sur la landing)</label>
      {photo && (
        <div style={{ marginBottom: 8 }}>
          <img
            src={`/api/media/${encodeURIComponent(photo)}`}
            alt=""
            style={{ width: '100%', height: 120, objectFit: 'cover', borderRadius: 12, border: '1px solid var(--line)' }}
          />
        </div>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          style={{ display: 'none' }}
          onChange={(e) => { send(e.target.files?.[0]); e.target.value = ''; }}
        />
        <button
          type="button"
          className="btn outline sm"
          style={{ flex: 1 }}
          onClick={() => !busy && input.current?.click()}
          disabled={busy}
        >
          <IconUpload size={14} /> {busy ? 'Envoi…' : (photo ? 'Remplacer la photo' : 'Choisir une photo')}
        </button>
        {photo && (
          <button type="button" className="btn danger sm" onClick={() => onChange(null)}>
            Retirer
          </button>
        )}
      </div>
    </div>
  );
}
