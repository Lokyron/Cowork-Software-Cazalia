import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { api, msg } from '../api.js';
import { prepareImage } from '../lib/image.js';
import ActionButton, { useActionState } from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconBuilding,
  IconPlus,
  IconEdit,
  IconUsers,
  IconCheckCircle,
  IconFileText,
  IconX,
  IconRefresh,
  IconImage,
  IconTrash,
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

// Centimes (API) → chaîne euros pour l'édition ('' si forfait non défini).
const centsToEur = (c) => (c == null ? '' : String(c / 100));

// Modes de réservation proposés par défaut selon la catégorie choisie. N'est
// appliqué qu'à la CRÉATION et quand on CHANGE la catégorie dans le formulaire :
// l'ouverture d'un espace existant ne touche jamais à ses réglages.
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

export default function AdminSpaces() {
  const { toast } = useToast();
  const [spaces, setSpaces] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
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

  // Changement de catégorie : recale les modes sur le défaut de la catégorie. Un
  // bureau privé est une pièce unique réservée en entier (le serveur l'impose aussi).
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
    setDrawerOpen(true);
  };

  const startEdit = (s) => {
    setEditingId(s.id);
    setForm({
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
      color: s.color,
      description: s.description || '',
      tagline: s.tagline || '',
      amenities: s.amenities || '',
      photo: s.photo || null,
      position: s.position ?? 0,
      active: !!s.active,
    });
    setDrawerOpen(true);
  };

  const reset = useCallback(() => {
    setDrawerOpen(false);
    setEditingId(null);
    setForm(EMPTY);
  }, []);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') reset(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, reset]);

  const submit = async (e) => {
    e.preventDefault();
    const payload = {
      ...form,
      capacity: Number(form.capacity),
      position: Number(form.position) || 0,
      // Euros (laissés tels quels) ; le serveur convertit en centimes. '' = forfait non proposé.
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
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Espaces & Tarification</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Espaces d'inventaire (tarif par place) ou salle exclusive (forfait). Option de privatisation pour les salles focus.
          </p>
        </div>
        <div className="crm-header-actions">
          <ActionButton className="btn outline" onClick={load} disabled={loading} loadingLabel="Actualisation…" successLabel="Actualisé">
            <IconRefresh size={15} /> Actualiser
          </ActionButton>
          <button type="button" className="btn" onClick={openNew}>
            <IconPlus size={15} /> Nouvel espace
          </button>
        </div>
      </div>

      <div className="crm-kpi-grid">
        <div className="crm-kpi-card">
          <div className="crm-kpi-label">
            <span>Espaces configurés</span>
            <IconBuilding size={16} />
          </div>
          <div className="crm-kpi-val">{stats.total}</div>
          <div className="crm-kpi-sub">{stats.activeCount} actifs · {stats.hiddenCount} masqués</div>
        </div>

        <div className="crm-kpi-card">
          <div className="crm-kpi-label">
            <span>Capacité globale</span>
            <IconUsers size={16} />
          </div>
          <div className="crm-kpi-val">{stats.totalCapacity}</div>
          <div className="crm-kpi-sub">Places sur les espaces actifs</div>
        </div>

        <div className="crm-kpi-card">
          <div className="crm-kpi-label">
            <span>Réservables en ligne</span>
            <IconCheckCircle size={16} />
          </div>
          <div className="crm-kpi-val">{stats.onlineCount}</div>
          <div className="crm-kpi-sub">Paiement & confirmation directe</div>
        </div>

        <div className="crm-kpi-card">
          <div className="crm-kpi-label">
            <span>Sur devis</span>
            <IconFileText size={16} />
          </div>
          <div className="crm-kpi-val">{stats.quoteCount}</div>
          <div className="crm-kpi-sub">Demande d'offre personnalisée</div>
        </div>
      </div>

      <div className="crm-pills" style={{ marginBottom: 18 }}>
        {FILTER_PILLS.map((pill) => (
          <button
            key={pill.key}
            type="button"
            className={`crm-pill ${categoryFilter === pill.key ? 'active' : ''}`}
            onClick={() => setCategoryFilter(pill.key)}
          >
            {pill.label} ({countForPill(pill.key)})
          </button>
        ))}
      </div>

      {loading && !spaces.length ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>Chargement des espaces…</p>
        </div>
      ) : !filteredSpaces.length ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Aucun espace ne correspond à ce filtre.
          </p>
        </div>
      ) : (
        <div className="crm-spaces-grid">
          {filteredSpaces.map((s) => {
            const catLabel = CATEGORY_LABELS[s.category] || (s.kind === 'zone' ? 'Zone' : 'Salle');
            const capLabel = s.exclusive ? `${s.capacity} occ. max` : `${s.capacity} places`;
            const hourPrice = s.price_per_hour_cents != null ? `${centsToEur(s.price_per_hour_cents)} €` : '—';
            const halfPrice = s.price_half_day_cents != null ? `${centsToEur(s.price_half_day_cents)} €` : '—';
            const dayPrice = s.price_day_cents != null ? `${centsToEur(s.price_day_cents)} €` : '—';

            return (
              <article
                key={s.id}
                className="crm-space-card"
                style={{ opacity: s.active ? 1 : 0.68 }}
              >
                <div className="crm-space-top" style={{ background: s.color || '#1C3155' }} />

                <div className="crm-space-body">
                  <div className="crm-space-head">
                    <div>
                      <h3 className="crm-space-title">{s.name}</h3>
                      <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                        {catLabel} · {capLabel}
                      </div>
                    </div>
                    <span className="badge grey">#{s.position ?? 0}</span>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {s.online_bookable ? <span className="badge green">En ligne</span> : null}
                    {s.quote_available ? <span className="badge grey">Sur devis</span> : null}
                    {s.exclusive ? <span className="badge amber">Exclusif</span> : null}
                    {s.privatizable && !s.exclusive ? <span className="badge grey">Privatisable</span> : null}
                    <span className={`badge ${s.active ? 'green' : 'grey'}`}>
                      {s.active ? 'Actif' : 'Masqué'}
                    </span>
                  </div>

                  {s.tagline ? (
                    <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.45 }}>
                      {s.tagline}
                    </p>
                  ) : null}

                  <div className="crm-space-prices" style={{ marginTop: 'auto' }}>
                    <div>
                      <strong>{hourPrice}</strong>
                      <span>Heure</span>
                    </div>
                    <div>
                      <strong>{halfPrice}</strong>
                      <span>½-journée</span>
                    </div>
                    <div>
                      <strong>{dayPrice}</strong>
                      <span>Journée</span>
                    </div>
                  </div>
                </div>

                <div className="crm-space-foot">
                  <span className="muted" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {s.photo ? (
                      <>
                        <IconImage size={13} /> Photo personnalisée
                      </>
                    ) : (
                      s.kind === 'zone' ? 'Zone inventaire' : 'Salle dédiée'
                    )}
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn outline small" onClick={() => startEdit(s)}>
                      <IconEdit size={14} /> Modifier
                    </button>
                    <button
                      type="button"
                      className="btn danger small"
                      onClick={() => setDeleteConfirm({ id: s.id, name: s.name })}
                      aria-label={`Supprimer ${s.name}`}
                      title="Supprimer l'espace"
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {drawerOpen && (
        <div className="crm-drawer-overlay" onClick={reset}>
          <div
            className="crm-drawer-panel"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={editingId ? "Modifier l'espace" : 'Nouvel espace'}
          >
            <div className="crm-drawer-head">
              <h2 style={{ margin: 0, fontSize: 18 }}>
                {editingId ? "Modifier l'espace" : 'Nouvel espace'}
              </h2>
              <button
                type="button"
                className="ghost small"
                style={{ color: 'var(--ink)', border: '1px solid var(--line)', padding: '6px 8px' }}
                onClick={reset}
                aria-label="Fermer"
              >
                <IconX size={16} />
              </button>
            </div>

            <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
              <div className="crm-drawer-body">
                <div className="field">
                  <label>Nom</label>
                  <input value={form.name} onChange={set('name')} required />
                </div>

                <div className="row">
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
                  <label>
                    Catégorie{' '}
                    <span className="muted" style={{ fontWeight: 400 }}>
                      (grille de tarification ; les modes se règlent ci-dessous)
                    </span>
                  </label>
                  <select value={form.category} onChange={setCategory}>
                    <option value="">- Non catégorisé (aucune grille de prix) -</option>
                    <option value="OPEN_SPACE">Open Space (½-journée / journée)</option>
                    <option value="MEETING_ROOM">Salle de réunion (heure / forfaits)</option>
                    <option value="CONFIDENTIAL">Salle confidentielle (libre-service, même pièce que le bureau privatif)</option>
                    <option value="PRIVATE_OFFICE">Bureau privé (½-journée / journée, tarif de l'espace)</option>
                  </select>
                </div>

                <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0 }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={form.online_bookable} onChange={set('online_bookable')} />
                    Réservable en ligne
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0 }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={form.quote_available} onChange={set('quote_available')} />
                    Devis sur demande
                  </label>
                </div>

                <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                  Les deux modes sont cumulables (ex. bureau privé : ponctuel en ligne et longue durée sur devis).
                </p>

                <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={form.exclusive}
                      disabled={form.category === 'PRIVATE_OFFICE'}
                      onChange={set('exclusive')}
                    />
                    Réservation exclusive (bloque toute la salle, tarif forfait)
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0, opacity: form.exclusive ? 0.5 : 1 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={form.privatizable}
                      disabled={form.exclusive}
                      onChange={set('privatizable')}
                    />
                    Option privatisation (prendre toutes les places)
                  </label>
                </div>

                <div className="row">
                  <div className="field">
                    <label>{form.exclusive ? 'Tarif horaire € (forfait salle)' : 'Tarif horaire € (par place)'}</label>
                    <input type="number" min="0" step="0.01" value={form.price_per_hour} onChange={set('price_per_hour')} />
                  </div>
                  <div className="field" style={{ maxWidth: 110 }}>
                    <label>Ordre <span className="muted">(1, 2…)</span></label>
                    <input type="number" min="0" step="1" value={form.position} onChange={set('position')} />
                  </div>
                  <div className="field" style={{ maxWidth: 90 }}>
                    <label>Couleur</label>
                    <input type="color" value={form.color} onChange={set('color')} style={{ height: 42, padding: 4 }} />
                  </div>
                </div>

                <div className="row">
                  <div className="field">
                    <label>Forfait demi-journée € <span className="muted">(vide = non proposé)</span></label>
                    <input type="number" min="0" step="0.01" placeholder="ex. 12" value={form.price_half_day} onChange={set('price_half_day')} />
                  </div>
                  <div className="field">
                    <label>Forfait journée € <span className="muted">(vide = non proposé)</span></label>
                    <input type="number" min="0" step="0.01" placeholder="ex. 20" value={form.price_day} onChange={set('price_day')} />
                  </div>
                </div>

                <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                  La réservation en ligne d'un bureau privé exige un tarif demi-journée et/ou journée renseigné (supérieur à 0) :
                  à défaut, l'espace reste seulement sur devis. Seuls ces deux forfaits sont acceptés pour un bureau privé.
                </p>

                <SpacePhotoField
                  photo={form.photo}
                  onChange={(photo) => setForm((f) => ({ ...f, photo }))}
                  onError={(text) => toast.error('Envoi impossible', text)}
                />

                <div className="field">
                  <label>Phrase d'accroche <span className="muted">(carte de la landing ; vide = phrase par défaut)</span></label>
                  <input value={form.tagline} onChange={set('tagline')} placeholder="Ex. Jusqu'à 7 places sur ce créneau." />
                </div>

                <div className="field">
                  <label>Description (affichée sur la landing)</label>
                  <textarea rows={3} value={form.description} onChange={set('description')} placeholder="Descriptif de l'espace…" />
                </div>

                <div className="field">
                  <label>Prestations incluses (une par ligne)</label>
                  <textarea rows={4} value={form.amenities} onChange={set('amenities')} placeholder={'Wi-Fi fibre\nCafé à volonté\n…'} />
                </div>

                <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={form.active} onChange={set('active')} />
                  Actif (réservable)
                </label>
              </div>

              <div className="crm-drawer-foot">
                {editingId && (
                  <button
                    type="button"
                    className="btn danger"
                    style={{ marginRight: 'auto' }}
                    onClick={() => setDeleteConfirm({ id: editingId, name: form.name || 'cet espace' })}
                  >
                    <IconTrash size={15} /> Supprimer
                  </button>
                )}
                <button type="button" className="btn outline" onClick={reset}>Annuler</button>
                <ActionButton type="submit" className="btn" actionState={saveAct.state} successLabel="Enregistré !">
                  {editingId ? 'Enregistrer' : 'Créer'}
                </ActionButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteConfirm && (
        <div className="modal-backdrop" onClick={() => !deleting && setDeleteConfirm(null)}>
          <div
            className="modal"
            style={{ maxWidth: 440 }}
            role="dialog"
            aria-modal="true"
            aria-label="Confirmer la suppression de l'espace"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 style={{ marginTop: 0 }}>Supprimer l&apos;espace « {deleteConfirm.name} » ?</h2>
            <p className="muted" style={{ fontSize: 13.5, lineHeight: 1.5 }}>
              Êtes-vous sûr de vouloir supprimer cet espace ? Il sera déplacé dans la <strong>Corbeille</strong> et pourra être restauré si besoin.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
              <button type="button" className="outline" disabled={deleting} onClick={() => setDeleteConfirm(null)}>
                Non, annuler
              </button>
              <button type="button" className="danger" disabled={deleting} onClick={handleDelete}>
                <IconTrash size={14} /> {deleting ? 'Suppression…' : 'Oui, supprimer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Champ « photo de l'espace » : aperçu, envoi (glisser-déposer ou sélection) et
 * retrait. La photo est réduite dans le navigateur, envoyée à la bibliothèque de
 * médias, et c'est son NOM DE FICHIER qui est enregistré avec l'espace - elle
 * n'est donc pas perdue à la prochaine mise à jour de l'application.
 */
function SpacePhotoField({ photo, onChange, onError }) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef(null);

  const send = async (file) => {
    if (!file || !file.type?.startsWith('image/')) return;
    setBusy(true);
    try {
      const { blob, name } = await prepareImage(file);
      const up = await api.upload('/admin/media', blob, name);
      // La photo n'est rattachée qu'à l'enregistrement du formulaire : on ne
      // modifie pas l'espace dans le dos de l'utilisateur.
      onChange(up.file);
    } catch (err) { onError(msg(err.code)); } finally { setBusy(false); }
  };

  return (
    <div className="field">
      <label>Photo (affichée sur la landing)</label>
      <div className="space-photo-field">
        {photo && <img src={`/api/media/${encodeURIComponent(photo)}`} alt="" className="space-photo-preview" />}
        <div
          className={`dropzone compact ${over ? 'over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) send(e.dataTransfer.files?.[0]); }}
          onClick={() => !busy && input.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') input.current?.click(); }}
        >
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }}
            onChange={(e) => { send(e.target.files?.[0]); e.target.value = ''; }} />
          <span>{busy ? 'Envoi…' : (photo ? 'Remplacer la photo' : 'Glissez une photo ici, ou cliquez')}</span>
        </div>
      </div>
      {photo && (
        <button type="button" className="link-danger" style={{ marginTop: 6 }} onClick={() => onChange(null)}>
          Retirer la photo
        </button>
      )}
      <small className="muted">Enregistrée avec l'espace. Sans photo, celle livrée avec l'application est utilisée.</small>
    </div>
  );
}
