import { useEffect, useState, useCallback } from 'react';
import { api, msg } from '../api.js';
import { IconRefresh, IconSearch, IconTrash } from '../components/Icons.jsx';

const TYPE_LABELS = {
  all: 'Tout',
  reservation: 'Réservations',
  user: 'Membres',
  closure: 'Fermetures',
  promo: 'Codes promo',
  prospect: 'Prospects',
};

const TYPE_BADGES = {
  reservation: { label: 'Réservation', cls: 'badge' },
  user: { label: 'Membre', cls: 'badge green' },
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
  const [items, setItems] = useState([]);
  const [type, setType] = useState('all');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [feedback, setFeedback] = useState(null);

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
      setFeedback({ type: 'error', text: msg(err.code, err.serverMessage) });
    } finally {
      setLoading(false);
    }
  }, [type, q]);

  useEffect(() => {
    load();
  }, [load]);

  const restore = async (item) => {
    setFeedback(null);
    setBusyId(item.id);
    try {
      const res = await api.post(`/admin/trash/${item.id}/restore`);
      let text = `« ${item.label} » restauré avec succès.`;
      if (res.entity_type === 'reservation' && res.codes) {
        const parts = [];
        if (res.codes.wifi) parts.push('Wi-Fi régénéré');
        if (res.codes.access) parts.push('PIN porte régénéré');
        if (parts.length) text += ` (${parts.join(', ')})`;
      }
      if (Array.isArray(res.warnings) && res.warnings.length > 0) {
        text += ` Attention : ${res.warnings.join(' · ')}`;
      }
      setFeedback({ type: 'ok', text });
      setItems((prev) => prev.filter((x) => x.id !== item.id));
    } catch (err) {
      setFeedback({ type: 'error', text: msg(err.code, err.details || err.serverMessage) });
    } finally {
      setBusyId(null);
    }
  };

  const removeForever = async (item) => {
    if (!window.confirm(`Supprimer définitivement « ${item.label} » ? Cette action est irréversible.`)) return;
    setFeedback(null);
    setBusyId(item.id);
    try {
      await api.del(`/admin/trash/${item.id}`);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      setFeedback({ type: 'ok', text: `« ${item.label} » supprimé définitivement.` });
    } catch (err) {
      setFeedback({ type: 'error', text: msg(err.code, err.serverMessage) });
    } finally {
      setBusyId(null);
    }
  };

  const emptyAll = async () => {
    if (!items.length) return;
    if (!window.confirm(`Vider définitivement toute la corbeille (${items.length} élément(s)) ?`)) return;
    setFeedback(null);
    setLoading(true);
    try {
      await api.del('/admin/trash');
      setItems([]);
      setFeedback({ type: 'ok', text: 'La corbeille a été vidée.' });
    } catch (err) {
      setFeedback({ type: 'error', text: msg(err.code, err.serverMessage) });
    } finally {
      setLoading(false);
    }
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
          <button type="button" className="outline" onClick={load} disabled={loading}>
            <IconRefresh size={15} /> Actualiser
          </button>
          {items.length > 0 && (
            <button type="button" className="danger" onClick={emptyAll} disabled={loading}>
              <IconTrash size={15} /> Vider la corbeille
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className={`alert ${feedback.type === 'ok' ? 'ok' : 'error'}`} style={{ marginBottom: 16 }}>
          {feedback.text}
        </div>
      )}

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
                          <button
                            type="button"
                            className="small"
                            onClick={() => restore(item)}
                            disabled={isBusy}
                          >
                            {isBusy ? '…' : 'Restaurer'}
                          </button>
                          <button
                            type="button"
                            className="ghost small"
                            style={{ color: 'var(--red)', border: '1px solid rgba(190, 18, 60, 0.25)' }}
                            onClick={() => removeForever(item)}
                            disabled={isBusy}
                          >
                            Supprimer
                          </button>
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
