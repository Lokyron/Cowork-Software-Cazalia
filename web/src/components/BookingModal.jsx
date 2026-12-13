import { useEffect, useMemo, useState } from 'react';
import { api, msg } from '../api.js';
import { parisLocalToUtcIso } from '../time.js';
import TimeSelect from './TimeSelect.jsx';
import DatePicker from './DatePicker.jsx';
import { seatsBadge, seatsHeading } from '../seatsLabel.js';
import CreateMemberModal from './CreateMemberModal.jsx';
import { spaceModes } from '../price.js';
import { useToast } from './Toast.jsx';
import ActionButton, { useActionState } from './ActionButton.jsx';

// Modale de réservation depuis le planning.
//  - mode 'admin'  : choix du client (autocomplete + création rapide) + droits bypass.
//  - mode 'client' : le client courant est assigné automatiquement, règles strictes.
// `initial` = { date, startHM, endHM } préremplis par le drag/clic. `presetSpaceId`
// verrouille l'espace (réservation depuis un espace précis).
export default function BookingModal({ mode, presetSpaceId, initial, onClose, onCreated }) {
  const isAdmin = mode === 'admin';
  const { toast } = useToast();
  const act = useActionState();
  const [spaces, setSpaces] = useState([]);
  const [spaceId, setSpaceId] = useState(presetSpaceId ? String(presetSpaceId) : '');
  const [date, setDate] = useState(initial?.date || '');
  const [start, setStart] = useState(initial?.startHM || '09:00');
  const [end, setEnd] = useState(initial?.endHM || '10:00');
  const [seats, setSeats] = useState(1);
  const [avail, setAvail] = useState(null);

  // Admin : client + bypass
  const [members, setMembers] = useState([]);
  const [q, setQ] = useState('');
  const [client, setClient] = useState(null);
  const [showNewClient, setShowNewClient] = useState(false);
  const [ignoreHours, setIgnoreHours] = useState(false);
  const [overbook, setOverbook] = useState(false);
  const [customCost, setCustomCost] = useState('');

  // Côté client, on ne propose que les espaces réservables en ligne. L'admin
  // garde l'accès à tous les espaces (gestion back-office).
  useEffect(() => {
    api.get('/spaces').then((r) => {
      const all = r.spaces || [];
      setSpaces(isAdmin ? all : all.filter((s) => spaceModes(s).online));
    }).catch(() => {});
  }, [isAdmin]);
  useEffect(() => { if (isAdmin) api.get('/admin/members').then((r) => setMembers(r.members)).catch(() => {}); }, [isAdmin]);

  const space = spaces.find((s) => String(s.id) === String(spaceId));
  useEffect(() => { setSeats(1); }, [spaceId]);

  const iso = useMemo(() => {
    if (!date) return null;
    const s = parisLocalToUtcIso(date, start);
    const e = parisLocalToUtcIso(date, end);
    return { s, e, valid: e > s };
  }, [date, start, end]);

  useEffect(() => {
    if (!space || !iso || !iso.valid) { setAvail(null); return; }
    let cancelled = false;
    api.get(`/availability?space_id=${space.id}&from=${encodeURIComponent(iso.s)}&to=${encodeURIComponent(iso.e)}&seats=${seats}`)
      .then((r) => { if (!cancelled) setAvail(r); }).catch(() => { if (!cancelled) setAvail(null); });
    return () => { cancelled = true; };
  }, [space, iso, seats]);

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    if (!qq) return [];
    return members.filter((m) => `${m.display_name} ${m.email} ${m.phone || ''}`.toLowerCase().includes(qq)).slice(0, 8);
  }, [members, q]);

  const eur = (cents) => (cents == null ? '-' : ((Number(cents)) / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }));
  const costCents = avail?.cost; // centimes (tarif horaire)
  const customCents = customCost !== '' ? Math.round(Number(customCost) * 100) : null;
  const effectiveCents = isAdmin && customCents != null ? customCents : costCents;
  const full = avail && avail.seats_left < seats;
  const closedSlot = !isAdmin && Boolean(avail?.closed);
  const badge = seatsBadge(avail, space, seats);
  // Open Space et bureau privé : réservation par forfait (demi-journée / journée)
  // depuis la page Réserver - ce modal horaire ne le gère pas côté client.
  const openSpaceBlocked = !isAdmin && (space?.category === 'OPEN_SPACE' || space?.category === 'PRIVATE_OFFICE');

  const canSubmit = () => {
    if (!space || !iso || !iso.valid || act.state === 'loading') return false;
    if (isAdmin && !client) return false;
    if (!isAdmin && (full || closedSlot)) return false; // règles strictes côté client
    if (openSpaceBlocked) return false;
    if (!isAdmin && effectiveCents == null) return false; // tarif indisponible
    return true;
  };

  const submit = async () => {
    try {
      await act.run(async () => {
        if (isAdmin) {
          await api.post('/admin/reservations', {
            user_id: client.id, space_id: space.id, start_at: iso.s, end_at: iso.e, seats,
            ignore_hours: ignoreHours, allow_overbooking: overbook,
            custom_cost: customCost === '' ? undefined : Number(customCost),
          });
          const text = `Réservation créée pour ${client.display_name}.`;
          toast.ok('Réservation créée', text);
          onCreated?.(text);
        } else {
          // Membre : si un paiement est dû → redirection Stripe (résa créée au
          // webhook). Si l'abonnement couvre le créneau (0 €) → {free:true} et la
          // réservation est déjà confirmée.
          const r = await api.post('/reservations', { space_id: space.id, start_at: iso.s, end_at: iso.e, seats, tarif_type: 'heure' });
          if (r?.url) { window.location.assign(r.url); return; }
          const text = r?.free ? 'Réservation confirmée (incluse dans votre abonnement).' : 'Réservation confirmée.';
          toast.celebrate('Réservation confirmée !', text);
          onCreated?.(text);
        }
      }, { celebrate: !isAdmin });
    } catch (err) {
      toast.error('Réservation impossible', msg(err.code));
    }
  };

  return (
    <>
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(560px, 100%)' }}>
          <div className="flex-between" style={{ marginBottom: 12 }}>
            <h2 style={{ margin: 0 }}>Nouvelle réservation</h2>
            <button className="ghost" style={{ color: 'var(--ink)', border: '1px solid var(--line)' }} onClick={onClose}>✕</button>
          </div>

          {closedSlot && <div className="alert error">La plateforme est fermée sur ce créneau.</div>}

          <div className="field">
            <label>Espace</label>
            <select value={spaceId} onChange={(e) => setSpaceId(e.target.value)} disabled={!!presetSpaceId}>
              <option value="">- Choisir -</option>
              {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>

          {isAdmin && (
            <div className="field">
              <label>Client</label>
              {client ? (
                <div className="flex-between" style={{ gap: 8 }}>
                  <span><span className="dot" style={{ background: 'var(--accent)' }} />{client.display_name}</span>
                  <button className="outline small" onClick={() => { setClient(null); setQ(''); }}>Changer</button>
                </div>
              ) : (
                <>
                  <div style={{ position: 'relative' }}>
                    <input placeholder="Rechercher un client (nom, email, tél)…" value={q} onChange={(e) => setQ(e.target.value)} />
                    {filtered.length > 0 && (
                      <div className="ac-menu">
                        {filtered.map((m) => (
                          <button key={m.id} type="button" className="ac-item" onClick={() => { setClient(m); setQ(''); }}>
                            {m.display_name} <span className="muted">· {m.email}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <button className="outline small" onClick={() => setShowNewClient(true)}>＋ Nouveau client</button>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="row">
            <DatePicker
              label="Jour"
              value={date}
              onChange={setDate}
              permissive={isAdmin}
              availability={space ? { spaceId: space.id, seats, tarifType: 'heure' } : undefined}
            />
            <div className="field"><label>Début</label><TimeSelect value={start} onChange={(e) => setStart(e.target.value)} /></div>
            <div className="field"><label>Fin</label><TimeSelect value={end} onChange={(e) => setEnd(e.target.value)} /></div>
          </div>

          {space && !space.exclusive && (
            <div className="field" style={{ marginTop: 6 }}>
              <label>{space.privatizable ? 'Réservation' : seatsHeading(space)}</label>
              {space.privatizable ? (
                <select value={seats} onChange={(e) => setSeats(Number(e.target.value))} style={{ maxWidth: 240 }}>
                  <option value={1}>1 poste</option>
                  <option value={space.capacity}>Privatiser ({space.capacity} postes)</option>
                </select>
              ) : (
                <input type="number" min="1" max={space.capacity} value={seats} style={{ maxWidth: 100 }}
                  onChange={(e) => setSeats(Math.max(1, Math.min(space.capacity, Number(e.target.value) || 1)))} />
              )}
            </div>
          )}

          <div className="seats" style={{ margin: '10px 0' }}>
            {!iso || !iso.valid ? <span className="badge red">Créneau invalide</span>
              : !space ? <span className="muted">Choisissez un espace.</span>
              : avail == null ? <span className="muted">…</span>
              : <>
                  {badge ? <span className={`badge ${badge.tone}`}>{badge.text}</span> : <span className="muted">…</span>}
                  {' '}<span className="muted">
                    {effectiveCents == null ? 'tarif indisponible'
                      : (!isAdmin && avail.base_cents != null && avail.base_cents !== effectiveCents)
                        ? <><s>{eur(avail.base_cents)}</s> <strong>{eur(effectiveCents)}</strong>{avail.discount_label ? <> <span className="badge green">{avail.discount_label}</span></> : null}</>
                        : eur(effectiveCents)}
                  </span>
                </>}
          </div>

          {openSpaceBlocked && (
            <div className="alert" style={{ background: 'rgba(59,130,246,0.08)', borderColor: 'rgba(59,130,246,0.3)' }}>
              L'Open Space se réserve par demi-journée ou journée depuis la page <strong>Réserver</strong>.
            </div>
          )}

          {isAdmin && (
            <div className="card" style={{ background: 'rgba(59,130,246,0.06)', padding: 12, marginBottom: 12 }}>
              <div className="muted" style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>DROITS ADMIN (bypass)</div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={ignoreHours} onChange={(e) => setIgnoreHours(e.target.checked)} />
                Forcer hors horaires d'ouverture
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={overbook} onChange={(e) => setOverbook(e.target.checked)} />
                Autoriser le surbooking (dépasser la capacité)
              </label>
              <div className="field" style={{ marginTop: 8, maxWidth: 240 }}>
                <label>Tarif personnalisé / remise (euros)</label>
                <input type="number" min="0" step="0.01" placeholder={costCents != null ? `défaut ${(costCents / 100).toFixed(2)}` : 'défaut'} value={customCost}
                  onChange={(e) => setCustomCost(e.target.value)} />
              </div>
            </div>
          )}

          <div className="flex-between">
            <div className="muted seats">
              {isAdmin ? 'Montant' : 'À payer'} : <strong>{effectiveCents != null ? eur(effectiveCents) : '-'}</strong>
            </div>
            <ActionButton
              actionState={act.state}
              celebrate={!isAdmin}
              disabled={!canSubmit()}
              onClick={submit}
              loadingLabel="Validation…"
              successLabel="Confirmée !"
            >
              {isAdmin ? 'Réserver' : 'Payer et réserver'}
            </ActionButton>
          </div>
        </div>
      </div>

      {showNewClient && (
        <CreateMemberModal
          onClose={() => setShowNewClient(false)}
          onCreated={(u) => { if (u) setClient({ ...u, balance: 0 }); }}
        />
      )}
    </>
  );
}
