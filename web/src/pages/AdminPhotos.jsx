import { useEffect, useRef, useState } from 'react';
import { api, msg } from '../api.js';
import { prepareImage } from '../lib/image.js';
import { frameStyle } from '../components/Photo.jsx';
import ActionButton from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconAlertTriangle,
  IconBuilding,
  IconCheckCircle,
  IconEdit,
  IconImage,
  IconRefresh,
  IconTrash,
  IconUpload,
} from '../components/Icons.jsx';

// Écran « Photos » : les images de la page d'accueil sont modifiables ici, sans
// passer par le code ni par un accès au serveur. Les photos sont stockées dans
// un dossier persistant côté API (voir server/src/lib/media.js), elles survivent
// donc aux mises à jour de l'application.

function Section({ title, children, aside, hint }) {
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="flex-between"><h2 style={{ margin: 0 }}>{title}</h2>{aside}</div>
      {hint && <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>{hint}</p>}
      <div style={{ marginTop: 12 }}>{children}</div>
    </div>
  );
}

/**
 * Zone de dépôt : glisser-déposer ou clic pour choisir un ou plusieurs fichiers.
 * Les photos sont réduites dans le navigateur avant l'envoi.
 */
function DropZone({ onFiles, busy, multiple = true, label }) {
  const [over, setOver] = useState(false);
  const input = useRef(null);

  const take = (fileList) => {
    const files = [...(fileList || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) onFiles(multiple ? files : [files[0]]);
  };

  return (
    <div
      className={`dropzone ${over ? 'over' : ''} ${busy ? 'busy' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) take(e.dataTransfer.files); }}
      onClick={() => !busy && input.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') input.current?.click(); }}
    >
      <input
        ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple={multiple}
        style={{ display: 'none' }}
        onChange={(e) => { take(e.target.files); e.target.value = ''; }}
      />
      <IconUpload size={20} style={{ color: 'var(--accent)', marginBottom: 4 }} />
      <span>{busy ? 'Envoi en cours…' : (label || 'Glissez vos photos ici, ou cliquez pour les choisir')}</span>
      <small className="muted">JPEG, PNG ou WebP · réduites automatiquement avant l&apos;envoi</small>
    </div>
  );
}


// Format réel de chaque emplacement sur la page d'accueil : l'aperçu du
// cadrage doit montrer exactement ce que verront les visiteurs.
const FRAME_ASPECT = { carousel: '320 / 210', hero: '2 / 1', presentation: '4 / 3', spaces: '16 / 10' };
const DEFAULT_FRAME = { zoom: 1, posX: 50, posY: 50 };
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * Éditeur de cadrage (non destructif) : glisser pour déplacer, molette ou
 * curseur pour zoomer. Le fichier d'origine n'est jamais modifié ; seul le
 * cadrage de CET emplacement est enregistré.
 */
function FrameEditor({ target, onClose, onSaved }) {
  const { toast } = useToast();
  const [frame, setFrame] = useState({ ...DEFAULT_FRAME, ...(target.frame || {}) });
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const drag = useRef(null);

  // La molette doit pouvoir empêcher le défilement de la page : écouteur natif non passif.
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      setFrame((f) => ({ ...f, zoom: clamp(Math.round((f.zoom - e.deltaY * 0.002) * 100) / 100, 1, 3) }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const down = (e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
  };
  const move = (e) => {
    if (!drag.current) return;
    const r = box.current.getBoundingClientRect();
    const dx = e.clientX - drag.current.x;
    const dy = e.clientY - drag.current.y;
    drag.current = { x: e.clientX, y: e.clientY };
    // Faire glisser l'image vers la droite révèle sa partie gauche : la position recule.
    setFrame((f) => ({
      ...f,
      posX: clamp(f.posX - (dx / r.width) * 100 / f.zoom, 0, 100),
      posY: clamp(f.posY - (dy / r.height) * 100 / f.zoom, 0, 100),
    }));
  };
  const up = () => { drag.current = null; };

  const save = async (value) => {
    setBusy(true);
    try {
      await api.put('/admin/media/frame', { context: target.context, target: target.key, frame: value });
      await onSaved();
      toast.ok(value ? 'Cadrage enregistré' : 'Cadrage réinitialisé');
      onClose();
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      setBusy(false);
      throw err;
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal frame-editor" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Cadrer la photo</h2>
        <p className="muted" style={{ fontSize: 13, margin: '0 0 12px' }}>
          {target.label} · Glissez l&apos;image pour la déplacer, utilisez la molette ou le curseur pour zoomer.
          La photo d&apos;origine n&apos;est pas modifiée.
        </p>
        <div
          ref={box}
          className="frame-preview"
          style={{ aspectRatio: FRAME_ASPECT[target.context] }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        >
          <img src={target.url} alt="" draggable={false} className="photo-img" style={frameStyle(frame)} />
        </div>
        <label className="frame-zoom">
          <span>Zoom ×{frame.zoom.toFixed(2)}</span>
          <input
            type="range" min="1" max="3" step="0.05" value={frame.zoom}
            onChange={(e) => setFrame((f) => ({ ...f, zoom: Number(e.target.value) }))}
          />
        </label>
        <div className="flex-between" style={{ marginTop: 14, gap: 8 }}>
          <ActionButton className="outline" onClick={() => save(null)} disabled={busy} loadingLabel="…" successLabel="Réinitialisé">
            <IconRefresh size={14} /> Réinitialiser
          </ActionButton>
          <span style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="outline" onClick={onClose} disabled={busy}>Annuler</button>
            <ActionButton onClick={() => save({ zoom: frame.zoom, posX: frame.posX, posY: frame.posY })} disabled={busy} loadingLabel="…" successLabel="Enregistré !">
              <IconCheckCircle size={14} /> Enregistrer
            </ActionButton>
          </span>
        </div>
      </div>
    </div>
  );
}

export default function AdminPhotos() {
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState({ from: null, over: null });
  const [framing, setFraming] = useState(null); // photo en cours de cadrage

  const load = async () => setData(await api.get('/admin/media'));
  useEffect(() => { load().catch(() => {}); }, []);

  /** Réduit puis envoie une liste de fichiers vers un emplacement donné. */
  const send = async (files, slot) => {
    setBusy(true);
    try {
      for (const file of files) {
        const { blob, name } = await prepareImage(file);
        await api.upload(`/admin/media?slot=${slot}`, blob, name);
      }
      await load();
      toast.ok(files.length > 1 ? `${files.length} photos ajoutées` : 'Photo ajoutée');
    } catch (err) { toast.error('Envoi impossible', msg(err.code)); } finally { setBusy(false); }
  };

  const remove = async (file) => {
    setBusy(true);
    try {
      await api.del(`/admin/media/${encodeURIComponent(file)}`);
      await load();
      toast.ok('Photo supprimée');
    } catch (err) { toast.error('Suppression impossible', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  const clearSlot = async (slot) => {
    setBusy(true);
    try {
      await api.put('/admin/media/slot', { slot, file: null });
      await load();
      toast.ok('Photo retirée', 'La photo livrée avec l\'application reprend sa place.');
    } catch (err) { toast.error('Retrait impossible', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  // ── Réordonnancement du carrousel (glisser-déposer natif) ─────────────────
  const dropAt = async (toIndex) => {
    const from = drag.from;
    setDrag({ from: null, over: null });
    if (from == null || from === toIndex) return;
    const order = data.carousel.map((p) => p.file);
    const [moved] = order.splice(from, 1);
    order.splice(toIndex, 0, moved);
    // Affichage optimiste : la vignette suit la souris sans attendre l'API.
    setData((c) => ({ ...c, carousel: order.map((f) => c.carousel.find((p) => p.file === f)) }));
    try {
      const r = await api.put('/admin/media/carousel', { order });
      setData((c) => ({ ...c, carousel: r.carousel }));
      toast.ok('Ordre du carrousel mis à jour');
    } catch (err) { toast.error('Erreur', msg(err.code)); await load(); }
  };

  const setSpacePhoto = async (spaceId, file) => {
    setBusy(true);
    try {
      await api.put(`/admin/spaces/${spaceId}`, { photo: file });
      await load();
      toast.ok('Photo de l\'espace mise à jour');
    } catch (err) { toast.error('Erreur', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  if (!data) return <p className="muted">Chargement…</p>;

  const spacesWithPhoto = data.spaces.filter((s) => Boolean(s.photo)).length;

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Photos</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Les images de la page d&apos;accueil et des espaces, modifiables sans toucher au code.
          </p>
        </div>
        <div className="crm-header-actions">
          <span className={`badge ${data.writable === false ? 'red' : 'green'}`}>
            {data.writable === false ? 'Stockage lecture seule' : 'Galerie prête'}
          </span>
        </div>
      </div>

      {data.writable === false && (
        <div className="alert error" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <IconAlertTriangle size={18} />
          <span>
            Le dossier des photos n&apos;est pas accessible en écriture sur le serveur : les envois échoueront.
            Vérifiez le volume <code>/gallery</code> et son propriétaire (uid 1000).
          </span>
        </div>
      )}

      <div className="crm-kpi-grid">
        <div className="crm-kpi-card">
          <div className="crm-kpi-label"><span>Carrousel</span><IconImage size={16} /></div>
          <div className="crm-kpi-val">{data.carousel.length}</div>
          <div className="crm-kpi-sub">Photo{data.carousel.length > 1 ? 's' : ''} en galerie</div>
        </div>
        <div className="crm-kpi-card">
          <div className="crm-kpi-label"><span>Bandeau du haut</span><IconImage size={16} /></div>
          <div className="crm-kpi-val">{data.hero ? 'Personnalisé' : 'Origine'}</div>
          <div className="crm-kpi-sub">En-tête d&apos;accueil</div>
        </div>
        <div className="crm-kpi-card">
          <div className="crm-kpi-label"><span>Présentation</span><IconImage size={16} /></div>
          <div className="crm-kpi-val">{data.presentation ? 'Personnalisée' : 'Origine'}</div>
          <div className="crm-kpi-sub">Section « Le lieu »</div>
        </div>
        <div className="crm-kpi-card">
          <div className="crm-kpi-label"><span>Espaces</span><IconBuilding size={16} /></div>
          <div className="crm-kpi-val">{spacesWithPhoto} / {data.spaces.length}</div>
          <div className="crm-kpi-sub">Salles illustrées</div>
        </div>
      </div>

      {/* ── Carrousel ──────────────────────────────────────────────────────── */}
      <Section
        title="Carrousel de la page d'accueil"
        aside={<span className="badge grey">{data.carousel.length} photo{data.carousel.length > 1 ? 's' : ''}</span>}
        hint="Glissez les vignettes pour changer leur ordre d'apparition."
      >
        <DropZone onFiles={(f) => send(f, 'carousel')} busy={busy} />
        <div className="photo-grid">
          {data.carousel.map((p, i) => (
            <figure
              key={p.file}
              className={`photo-tile ${drag.over === i ? 'drop-target' : ''} ${drag.from === i ? 'dragging' : ''}`}
              draggable
              onDragStart={() => setDrag({ from: i, over: i })}
              onDragOver={(e) => { e.preventDefault(); setDrag((d) => ({ ...d, over: i })); }}
              onDragEnd={() => setDrag({ from: null, over: null })}
              onDrop={(e) => { e.preventDefault(); dropAt(i); }}
            >
              <img src={p.url} alt="" loading="lazy" />
              <figcaption>
                <span className="muted">{i + 1}</span>
                <button type="button" className="link-action" onClick={() => setFraming({ context: 'carousel', key: p.file, url: p.url, label: 'Carrousel', frame: data.frames?.carousel?.[p.file] })} disabled={busy}>
                  <IconEdit size={13} /> Cadrer {data.frames?.carousel?.[p.file] ? <IconCheckCircle size={13} /> : null}
                </button>
                <button type="button" className="link-danger" onClick={() => remove(p.file)} disabled={busy}>
                  <IconTrash size={13} /> Supprimer
                </button>
              </figcaption>
            </figure>
          ))}
          {data.carousel.length === 0 && <p className="muted">Aucune photo : le carrousel est masqué sur la page d&apos;accueil.</p>}
        </div>
      </Section>

      {/* ── Emplacements uniques ───────────────────────────────────────────── */}
      {[
        { slot: 'hero', title: 'Bandeau du haut', hint: "Grande photo derrière le titre, en haut de la page d'accueil. Format paysage conseillé." },
        { slot: 'presentation', title: 'Photo de présentation', hint: 'Photo de la section « Le lieu », à côté du texte de présentation.' },
      ].map(({ slot, title, hint }) => {
        const current = data[slot];
        return (
          <Section key={slot} title={title} hint={hint}
            aside={current ? (
              <ActionButton className="outline" onClick={() => clearSlot(slot)} disabled={busy} loadingLabel="…" successLabel="Retirée">
                <IconTrash size={14} /> Retirer
              </ActionButton>
            ) : <span className="badge grey">photo d&apos;origine</span>}
          >
            {current ? (
              <div className="photo-slot">
                <div>
                  <img src={current.url} alt="" />
                  <button type="button" className="outline" style={{ marginTop: 8 }} onClick={() => setFraming({ context: slot, key: null, url: current.url, label: title, frame: data.frames?.[slot] })} disabled={busy}>
                    <IconEdit size={14} /> Cadrer {data.frames?.[slot] ? <IconCheckCircle size={14} /> : null}
                  </button>
                </div>
                <DropZone onFiles={(f) => send(f, slot)} busy={busy} multiple={false} label="Remplacer cette photo" />
              </div>
            ) : (
              <DropZone onFiles={(f) => send(f, slot)} busy={busy} multiple={false} />
            )}
          </Section>
        );
      })}

      {/* ── Photos des espaces ─────────────────────────────────────────────── */}
      <Section
        title="Photos des espaces"
        hint="Chaque salle porte sa propre photo. Elle se règle aussi depuis l'écran Espaces."
      >
        <div className="photo-grid">
          {data.spaces.map((s) => (
            <figure key={s.id} className="photo-tile">
              {s.url ? (
                <img src={s.url} alt={s.name} loading="lazy" />
              ) : (
                <div className="photo-ph">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <IconImage size={18} /> {s.name}
                  </span>
                </div>
              )}
              <figcaption>
                <strong style={{ fontSize: 13 }}>{s.name}</strong>
                {s.photo && (
                  <button type="button" className="link-action" onClick={() => setFraming({ context: 'spaces', key: s.id, url: s.url, label: s.name, frame: data.frames?.spaces?.[s.id] })} disabled={busy}>
                    <IconEdit size={13} /> Cadrer {data.frames?.spaces?.[s.id] ? <IconCheckCircle size={13} /> : null}
                  </button>
                )}
                {s.photo && (
                  <button type="button" className="link-danger" onClick={() => setSpacePhoto(s.id, null)} disabled={busy}>
                    <IconTrash size={13} /> Retirer
                  </button>
                )}
              </figcaption>
              <SpaceUpload spaceId={s.id} onDone={load} />
            </figure>
          ))}
          {data.spaces.length === 0 && <p className="muted">Aucun espace actif.</p>}
        </div>
      </Section>

      {framing && <FrameEditor target={framing} onClose={() => setFraming(null)} onSaved={load} />}
    </div>
  );
}

/** Bouton d'envoi d'une photo pour un espace : envoi puis rattachement à la salle. */
function SpaceUpload({ spaceId, onDone }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const input = useRef(null);

  const pick = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const { blob, name } = await prepareImage(file);
      // Sans `slot` : la photo rejoint la bibliothèque, puis on la rattache à la salle.
      const up = await api.upload('/admin/media', blob, name);
      await api.put(`/admin/spaces/${spaceId}`, { photo: up.file });
      await onDone();
      toast.ok('Photo de l\'espace mise à jour');
    } catch (err) { toast.error('Envoi impossible', msg(err.code)); } finally { setBusy(false); }
  };

  return (
    <>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }}
        onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      <button type="button" className="outline" style={{ width: '100%' }} onClick={() => input.current?.click()} disabled={busy}>
        <IconUpload size={14} /> {busy ? 'Envoi…' : 'Choisir une photo'}
      </button>
    </>
  );
}
