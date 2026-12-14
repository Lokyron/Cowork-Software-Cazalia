import { useEffect, useState, useCallback } from 'react';
import { api, msg } from '../api.js';
import ActionButton from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import { IconRefresh, IconSearch, IconTrash } from '../components/Icons.jsx';

const TYPE_LABELS = {
  all: 'Tout',
  reservation: 'Réservations',
  user: 'Membres',
  space: 'Espaces',
  closure: 'Fermetures',
  promo: 'Codes promo',
  prospect: 'Prospects',
};

const TYPE_BADGES = {
  reservation: { label: 'Réservation', cls: 'badge' },
  user: { label: 'Membre', cls: 'badge green' },
  space: { label: 'Espace', cls: 'badge' },
  closure: { label: 'Fermeture', cls: 'badge grey' },
  promo: { label: 'Code promo', cls: 'badge' },
  prospect: { label: 'Prospect', cls: 'badge grey' },
};

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AdminTrash() {
  const { toast } = useToast();
  const [items, setItems] = useState([]);
  const [type, setType] = useState('all');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (type !== 'all') params.set('type', type);
      if (q.trim()) params.set('q', q.trim());
      const qs = params.toString();
      const res = await api.get(`/admin/trash${qs ? `?${qs}` : ''}`);
      setItems(res.items || []);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code, err.serverMessage));
      throw err;
    } finally {
      setLoading(false);
    }
  }, [type, q, toast]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const restore = async (item) => {
    setBusyId(item.id);
    try {
      const res = await api.post(`/admin/trash/${item.id}/restore`);
      const details = [];
      if (res.entity_type === 'reservation' && res.codes) {
        if (res.codes.wifi) details.push('Wi-Fi régénéré');
        if (res.codes.access) details.push('PIN porte régénéré');
      }
      toast.ok('Élément restauré', `« ${item.label} »${details.length ? ` (${details.join(', ')})` : ''}`);
      if (Array.isArray(res.warnings) && res.warnings.length > 0) {
        toast.warn('Attention', res.warnings.join(' · '));
      }
      setItems((prev) => prev.filter((x) => x.id !== item.id));
    } catch (err) {
      toast.error('Restauration impossible', msg(err.code, err.details || err.serverMessage));
      throw err;
    } finally {
      setBusyId(null);
    }
  };

  const removeForever = (item) => {
    if (!window.confirm(`Supprimer définitivement « ${item.label} » ? Cette action est irréversible.`)) return;
    return (async () => {
      setBusyId(item.id);
      try {
        await api.del(`/admin/trash/${item.id}`);
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        toast.ok('Supprimé définitivement', `« ${item.label} » a été supprimé.`);
      } catch (err) {
        toast.error('Suppression impossible', msg(err.code, err.serverMessage));
        throw err;
      } finally {
        setBusyId(null);
      }
    })();
  };

  const emptyAll = () => {
    if (!items.length) return;
    if (!window.confirm(`Vider définitivement toute la corbeille (${items.length} élément(s)) ?`)) return;
    return (async () => {
      setLoading(true);
      try {
        await api.del('/admin/trash');
        setItems([]);
        toast.ok('Corbeille vidée');
      } catch (err) {
        toast.error('Vidage impossible', msg(err.code, err.serverMessage));
        throw err;
      } finally {
        setLoading(false);
      }
    })();
  };

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>Corbeille</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Les éléments supprimés restent restaurables pendant 30 jours avant purge automatique.
          </p>
        </div>
        <div className="crm-header-actions">
          <ActionButton className="outline" onClick={load} disabled={loading} loadingLabel="Actualisation…" successLabel="Actualisé">
            <IconRefresh size={15} /> Actualiser
          </ActionButton>
          {items.length > 0 && (
            <ActionButton className="danger" onClick={emptyAll} disabled={loading} loadingLabel="Vidage…" successLabel="Vidée !">
              <IconTrash size={15} /> Vider la corbeille
            </ActionButton>
          )}
        </div>
      </div>

      <div className="card crm-toolbar">
        <div className="crm-toolbar-row">
          <div className="crm-search-box">
            <IconSearch size={16} className="crm-search-icon" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Rechercher par nom, e-mail, espace…"
            />
          </div>
        </div>
        <div className="crm-pills" style={{ marginTop: 10 }}>
          {Object.entries(TYPE_LABELS).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`crm-pill ${type === key ? 'active' : ''}`}
              onClick={() => setType(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Élément</th>
                <th>Supprimé le</th>
                <th>Expiration</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 28 }}>
                    Chargement…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 28 }}>
                    La corbeille est vide.
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const badge = TYPE_BADGES[item.entity_type] || { label: item.entity_type, cls: 'badge grey' };
                  const isBusy = busyId === item.id;
                  return (
                    <tr key={item.id}>
                      <td><span className={badge.cls}>{badge.label}</span></td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{item.label}</div>
                        {item.subtitle && <div className="muted" style={{ fontSize: 12.5 }}>{item.subtitle}</div>}
                      </td>
                      <td>
                        <div>{fmtDate(item.deleted_at)}</div>
                        {item.deleted_by_name && (
                          <div className="muted" style={{ fontSize: 12 }}>par {item.deleted_by_name}</div>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${item.days_remaining <= 5 ? 'red' : 'grey'}`}>
                          {item.days_remaining} j restant{item.days_remaining > 1 ? 's' : ''}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 8 }}>
                          <ActionButton
                            className="small"
                            onClick={() => restore(item)}
                            disabled={isBusy}
                            loadingLabel="…"
                            successLabel="Restauré !"
                          >
                            Restaurer
                          </ActionButton>
                          <ActionButton
                            className="ghost small"
                            style={{ color: 'var(--red)', border: '1px solid rgba(190, 18, 60, 0.25)' }}
                            onClick={() => removeForever(item)}
                            disabled={isBusy}
                            loadingLabel="…"
                            successLabel="Supprimé"
                          >
                            Supprimer
                          </ActionButton>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
