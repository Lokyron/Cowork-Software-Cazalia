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
  IconX,
} from '../components/Icons.jsx';

const FRAME_ASPECT = {
  carousel: '320 / 210',
  hero: '2 / 1',
  presentation: '4 / 3',
  spaces: '16 / 10',
};
const DEFAULT_FRAME = { zoom: 1, posX: 50, posY: 50 };
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function IconArrowUp({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m18 15-6-6-6 6" />
    </svg>
  );
}

function IconArrowDown({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function MobileUploadBtn({ onFiles, busy, multiple = true, label = 'Ajouter une photo' }) {
  const input = useRef(null);
  const take = (fileList) => {
    const files = [...(fileList || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) onFiles(multiple ? files : [files[0]]);
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple={multiple}
        style={{ display: 'none' }}
        onChange={(e) => { take(e.target.files); e.target.value = ''; }}
      />
      <button
        type="button"
        className="btn outline sm"
        onClick={() => !busy && input.current?.click()}
        disabled={busy}
      >
        <IconUpload size={14} /> {busy ? 'Envoi…' : label}
      </button>
    </>
  );
}

function MobileSpaceUpload({ spaceId, onDone }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const input = useRef(null);

  const pick = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const { blob, name } = await prepareImage(file);
      const up = await api.upload('/admin/media', blob, name);
      await api.put(`/admin/spaces/${spaceId}`, { photo: up.file });
      await onDone();
      toast.ok("Photo de l'espace mise à jour");
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }}
      />
      <button
        type="button"
        className="btn outline sm block"
        onClick={() => input.current?.click()}
        disabled={busy}
      >
        <IconUpload size={13} /> {busy ? 'Envoi…' : 'Choisir photo'}
      </button>
    </>
  );
}

function MobileFrameSheet({ target, onClose, onSaved }) {
  const { toast } = useToast();
  const [frame, setFrame] = useState({ ...DEFAULT_FRAME, ...(target.frame || {}) });
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const drag = useRef(null);

  const down = (e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
  };
  const move = (e) => {
    if (!drag.current || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const dx = e.clientX - drag.current.x;
    const dy = e.clientY - drag.current.y;
    drag.current = { x: e.clientX, y: e.clientY };
    setFrame((f) => ({
      ...f,
      posX: clamp(f.posX - ((dx / r.width) * 100) / f.zoom, 0, 100),
      posY: clamp(f.posY - ((dy / r.height) * 100) / f.zoom, 0, 100),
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
    <div className="sheet-backdrop open" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Cadrer la photo">
        <div className="sheet-handle" />
        <div className="sheet-header">
          <h2>Cadrer : {target.label}</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Fermer">
            <IconX size={16} />
          </button>
        </div>
        <div className="sheet-body">
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '0 0 10px' }}>
            Glissez l&apos;image au doigt pour la positionner, réglez le zoom ci-dessous.
          </p>

          <div
            ref={box}
            style={{
              width: '100%',
              aspectRatio: FRAME_ASPECT[target.context] || '16 / 10',
              overflow: 'hidden',
              borderRadius: 14,
              border: '1px solid var(--line-strong)',
              background: '#1C252E',
              touchAction: 'none',
              cursor: 'grab',
              marginBottom: 14,
            }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <img
              src={target.url}
              alt=""
              draggable={false}
              style={{ width: '100%', height: '100%', display: 'block', ...frameStyle(frame) }}
            />
          </div>

          <div className="field">
            <label style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Zoom</span>
              <span className="mono">×{frame.zoom.toFixed(2)}</span>
            </label>
            <input
              type="range"
              min="1"
              max="3"
              step="0.05"
              value={frame.zoom}
              onChange={(e) => setFrame((f) => ({ ...f, zoom: Number(e.target.value) }))}
              style={{ padding: 0 }}
            />
          </div>

          <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 14 }}>
            Position : X {Math.round(frame.posX)}% · Y {Math.round(frame.posY)}%
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <ActionButton className="btn outline sm" onClick={() => save(null)} disabled={busy} loadingLabel="…" successLabel="Reset">
              <IconRefresh size={13} /> Réinitialiser
            </ActionButton>
            <ActionButton
              className="btn accent sm"
              style={{ flex: 1 }}
              onClick={() => save({ zoom: frame.zoom, posX: frame.posX, posY: frame.posY })}
              disabled={busy}
              loadingLabel="…"
              successLabel="Enregistré !"
            >
              <IconCheckCircle size={13} /> Enregistrer le cadrage
            </ActionButton>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function MobilePhotos() {
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [framing, setFraming] = useState(null);

  const load = async () => setData(await api.get('/admin/media'));
  useEffect(() => { load().catch(() => {}); }, []);

  const send = async (files, slot) => {
    setBusy(true);
    try {
      for (const file of files) {
        const { blob, name } = await prepareImage(file);
        await api.upload(`/admin/media?slot=${slot}`, blob, name);
      }
      await load();
      toast.ok(files.length > 1 ? `${files.length} photos ajoutées` : 'Photo ajoutée');
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (file) => {
    setBusy(true);
    try {
      await api.del(`/admin/media/${encodeURIComponent(file)}`);
      await load();
      toast.ok('Photo supprimée');
    } catch (err) {
      toast.error('Suppression impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const clearSlot = async (slot) => {
    setBusy(true);
    try {
      await api.put('/admin/media/slot', { slot, file: null });
      await load();
      toast.ok('Photo retirée', "La photo d'origine reprend sa place.");
    } catch (err) {
      toast.error('Retrait impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const moveCarousel = async (fromIndex, delta) => {
    const toIndex = fromIndex + delta;
    if (!data?.carousel || toIndex < 0 || toIndex >= data.carousel.length) return;
    const order = data.carousel.map((p) => p.file);
    const [moved] = order.splice(fromIndex, 1);
    order.splice(toIndex, 0, moved);
    setData((c) => ({ ...c, carousel: order.map((f) => c.carousel.find((p) => p.file === f)) }));
    try {
      const r = await api.put('/admin/media/carousel', { order });
      setData((c) => ({ ...c, carousel: r.carousel }));
      toast.ok('Ordre du carrousel mis à jour');
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      await load();
    }
  };

  const setSpacePhoto = async (spaceId, file) => {
    setBusy(true);
    try {
      await api.put(`/admin/spaces/${spaceId}`, { photo: file });
      await load();
      toast.ok("Photo de l'espace mise à jour");
    } catch (err) {
      toast.error('Erreur', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>Chargement…</div>;
  }

  const spacesWithPhoto = data.spaces.filter((s) => Boolean(s.photo)).length;

  return (
    <div>
      {data.writable === false && (
        <div className="card" style={{ borderLeft: '4px solid var(--red)', marginBottom: 12, fontSize: 12.5, color: 'var(--red)' }}>
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <IconAlertTriangle size={15} /> Stockage lecture seule
          </strong>
          <div style={{ marginTop: 4 }}>
            Le dossier <code>/gallery</code> n&apos;est pas accessible en écriture sur le serveur.
          </div>
        </div>
      )}

      <div className="kpi-grid" style={{ marginBottom: 14 }}>
        <div className="kpi-card">
          <div className="kpi-top"><span>Carrousel</span><IconImage size={15} /></div>
          <div className="kpi-val">{data.carousel.length}</div>
          <div className="kpi-sub">En galerie</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span>Bandeau Hero</span><IconImage size={15} /></div>
          <div className="kpi-val" style={{ fontSize: 17 }}>{data.hero ? 'Personnalisé' : 'Origine'}</div>
          <div className="kpi-sub">En-tête d&apos;accueil</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span>Présentation</span><IconImage size={15} /></div>
          <div className="kpi-val" style={{ fontSize: 17 }}>{data.presentation ? 'Personnalisée' : 'Origine'}</div>
          <div className="kpi-sub">Section Le lieu</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span>Espaces</span><IconBuilding size={15} /></div>
          <div className="kpi-val">{spacesWithPhoto} / {data.spaces.length}</div>
          <div className="kpi-sub">Salles illustrées</div>
        </div>
      </div>

      {/* ── Carrousel ── */}
      <div className="section-head">
        <div className="section-title">Carrousel ({data.carousel.length})</div>
        <MobileUploadBtn onFiles={(f) => send(f, 'carousel')} busy={busy} multiple label="+ Ajouter" />
      </div>

      {data.carousel.length === 0 ? (
        <div className="card" style={{ color: 'var(--muted)', fontSize: 12.5 }}>
          Aucune photo : le carrousel est masqué sur la page d&apos;accueil.
        </div>
      ) : (
        <div className="photo-grid">
          {data.carousel.map((p, i) => (
            <div key={p.file} className="photo-tile">
              <div style={{ position: 'relative', height: 96, background: 'var(--bg-deep)' }}>
                <img src={p.url} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                <span
                  className="mono"
                  style={{
                    position: 'absolute',
                    top: 6,
                    left: 6,
                    background: 'rgba(37,52,65,0.82)',
                    color: '#fff',
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '2px 6px',
                    borderRadius: 6,
                  }}
                >
                  #{i + 1}
                </span>
              </div>
              <div style={{ padding: '8px 9px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, marginBottom: 6 }}>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      className="btn outline sm"
                      style={{ padding: '4px 6px' }}
                      disabled={busy || i === 0}
                      onClick={() => moveCarousel(i, -1)}
                      aria-label="Monter"
                    >
                      <IconArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn outline sm"
                      style={{ padding: '4px 6px' }}
                      disabled={busy || i === data.carousel.length - 1}
                      onClick={() => moveCarousel(i, 1)}
                      aria-label="Descendre"
                    >
                      <IconArrowDown size={13} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="section-link"
                    style={{ fontSize: 11.5, color: 'var(--red)' }}
                    onClick={() => remove(p.file)}
                    disabled={busy}
                    aria-label="Supprimer"
                  >
                    <IconTrash size={13} />
                  </button>
                </div>
                <button
                  type="button"
                  className="btn outline sm block"
                  onClick={() => setFraming({ context: 'carousel', key: p.file, url: p.url, label: `Carrousel #${i + 1}`, frame: data.frames?.carousel?.[p.file] })}
                  disabled={busy}
                >
                  <IconEdit size={12} /> Cadrer {data.frames?.carousel?.[p.file] ? <IconCheckCircle size={12} /> : null}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Emplacements uniques (Hero & Présentation) ── */}
      <div className="section-head">
        <div className="section-title">Emplacements accueil</div>
      </div>

      {[
        { slot: 'hero', title: 'Bandeau du haut', hint: "Grande photo d'en-tête (paysage)." },
        { slot: 'presentation', title: 'Photo de présentation', hint: 'Section « Le lieu ».' },
      ].map(({ slot, title, hint }) => {
        const current = data[slot];
        return (
          <div key={slot} className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <div>
                <strong style={{ fontSize: 13.5, color: 'var(--navy)' }}>{title}</strong>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{hint}</div>
              </div>
              {!current && <span className="badge grey">Origine</span>}
            </div>

            {current && (
              <img
                src={current.url}
                alt=""
                style={{ width: '100%', height: 120, objectFit: 'cover', borderRadius: 12, marginBottom: 8, border: '1px solid var(--line)' }}
              />
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <MobileUploadBtn
                onFiles={(f) => send(f, slot)}
                busy={busy}
                multiple={false}
                label={current ? 'Remplacer' : 'Choisir une photo'}
              />
              {current && (
                <>
                  <button
                    type="button"
                    className="btn outline sm"
                    onClick={() => setFraming({ context: slot, key: null, url: current.url, label: title, frame: data.frames?.[slot] })}
                    disabled={busy}
                  >
                    <IconEdit size={13} /> Cadrer {data.frames?.[slot] ? <IconCheckCircle size={13} /> : null}
                  </button>
                  <ActionButton className="btn danger sm" onClick={() => clearSlot(slot)} disabled={busy} loadingLabel="…" successLabel="Retirée">
                    <IconTrash size={13} /> Retirer
                  </ActionButton>
                </>
              )}
            </div>
          </div>
        );
      })}

      {/* ── Photos des espaces ── */}
      <div className="section-head">
        <div className="section-title">Photos des espaces</div>
      </div>

      {data.spaces.length === 0 ? (
        <div className="card" style={{ color: 'var(--muted)', fontSize: 12.5 }}>Aucun espace actif.</div>
      ) : (
        <div className="photo-grid">
          {data.spaces.map((s) => (
            <div key={s.id} className="photo-tile">
              {s.url ? (
                <img src={s.url} alt={s.name} loading="lazy" style={{ width: '100%', height: 92, objectFit: 'cover', display: 'block' }} />
              ) : (
                <div className="photo-thumb" style={{ justifyContent: 'center', alignItems: 'center' }}>
                  <IconImage size={18} />
                </div>
              )}
              <div style={{ padding: '8px 9px' }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--navy)', marginBottom: 6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {s.name}
                </div>
                <div style={{ display: 'grid', gap: 5 }}>
                  <MobileSpaceUpload spaceId={s.id} onDone={load} />
                  {s.photo && (
                    <div style={{ display: 'flex', gap: 5 }}>
                      <button
                        type="button"
                        className="btn outline sm"
                        style={{ flex: 1 }}
                        onClick={() => setFraming({ context: 'spaces', key: s.id, url: s.url, label: s.name, frame: data.frames?.spaces?.[s.id] })}
                        disabled={busy}
                      >
                        <IconEdit size={12} /> Cadrer
                      </button>
                      <button
                        type="button"
                        className="btn danger sm"
                        onClick={() => setSpacePhoto(s.id, null)}
                        disabled={busy}
                        aria-label="Retirer"
                      >
                        <IconTrash size={12} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {framing && (
        <MobileFrameSheet
          target={framing}
          onClose={() => setFraming(null)}
          onSaved={load}
        />
      )}
    </div>
  );
}
