import { useEffect, useState } from 'react';
import { api, msg } from '../api.js';
import ActionButton from './ActionButton.jsx';
import { useToast } from './Toast.jsx';
import {
  IconCopy,
  IconEdit,
  IconMail,
  IconPlus,
  IconSparkles,
  IconTrash,
  IconX,
} from './Icons.jsx';

import { normalizeEmailKind } from './EmailRecipientsSelector.jsx';

export const KIND_LABELS = {
  newsletter: 'Newsletter',
  important: 'Communication importante',
  announcement: 'Information générale / Annonce',
};

export const STARTERS = {
  newsletter: {
    title: 'Newsletter du mois',
    kind: 'newsletter',
    subject: 'Les nouveautés de Cazalia ce mois-ci',
    preheader: 'Actualités du coworking, prochains rendez-vous et disponibilités.',
    blocks: [
      { type: 'heading', eyebrow: 'Newsletter Cazalia', text: 'Bonjour {{first_name}}, quoi de neuf au coworking ?' },
      { type: 'paragraph', text: 'Voici les actualités de la semaine et les prochains temps forts pour travailler, échanger et profiter pleinement de votre espace à Boutonnet.' },
      { type: 'callout', tone: 'info', title: 'À retenir ce mois-ci', text: 'De nouveaux créneaux en salle de réunion sont ouverts à la réservation dès maintenant.' },
      { type: 'list', title: 'Au programme', items: ['Café d’accueil mardi à 9h00', 'Atelier coworking jeudi à 12h30', 'Nouveaux horaires d’accès pour les abonnés'] },
      { type: 'button', label: 'Accéder à mon espace', url: '{{dashboard_url}}' },
      { type: 'signature', text: 'À très vite chez Cazalia,\nL’équipe du coworking' },
    ],
  },
  important: {
    title: 'Communication importante',
    kind: 'important',
    subject: 'Information importante concernant votre espace Cazalia',
    preheader: 'Note d’information importante de l’équipe Cazalia.',
    blocks: [
      { type: 'heading', eyebrow: 'Communication importante', text: 'Bonjour {{first_name}},' },
      { type: 'paragraph', text: 'Nous vous partageons une information importante concernant le fonctionnement, les tarifs ou l’organisation de votre espace Cazalia.' },
      { type: 'callout', tone: 'accent', title: 'À noter', text: 'Ajoutez ici le détail essentiel à retenir (dates, modalités, règlement…).' },
      { type: 'button', label: 'Accéder à mon espace', url: '{{dashboard_url}}' },
      { type: 'signature', text: 'Bien cordialement,\nL’équipe Cazalia' },
    ],
  },
  announcement: {
    title: 'Information générale / Annonce',
    kind: 'announcement',
    subject: 'Invitation : rendez-vous chez Cazalia',
    preheader: 'Notez la date dans votre agenda et confirmez votre venue.',
    blocks: [
      { type: 'heading', eyebrow: 'Annonce', text: 'Rejoignez-nous pour un moment convivial' },
      { type: 'paragraph', text: 'Bonjour {{first_name}},\nNous organisons un nouveau rendez-vous au coworking et serions ravis de vous y retrouver.' },
      { type: 'callout', tone: 'accent', title: 'Infos pratiques', text: 'Date : à préciser\nLieu : Cazalia, 99 rue du Faubourg Boutonnet\nAccès libre pour les membres.' },
      { type: 'button', label: 'Réserver ma place', url: '{{dashboard_url}}' },
      { type: 'signature', text: 'Au plaisir de vous accueillir,\nL’équipe Cazalia' },
    ],
  },
};

const BLOCK_LABELS = {
  heading: 'Titre',
  paragraph: 'Paragraphe',
  callout: 'Encart mis en avant',
  button: 'Bouton d’action',
  list: 'Liste à puces',
  divider: 'Séparateur',
  signature: 'Signature',
};

function createEmptyBlock(type) {
  switch (type) {
    case 'heading': return { type: 'heading', eyebrow: '', text: 'Nouveau titre' };
    case 'paragraph': return { type: 'paragraph', text: '' };
    case 'callout': return { type: 'callout', tone: 'info', title: 'À noter', text: '' };
    case 'button': return { type: 'button', label: 'Accéder à mon espace', url: '{{dashboard_url}}' };
    case 'list': return { type: 'list', title: '', items: ['Premier point', 'Deuxième point'] };
    case 'divider': return { type: 'divider' };
    case 'signature': return { type: 'signature', text: 'À très vite chez Cazalia,\nL’équipe du coworking' };
    default: return { type: 'paragraph', text: '' };
  }
}

export default function GuidedEmailComposer({
  draft,
  onChange,
  campaigns,
  onLoadCampaign,
  onNewStarter,
  onSaveDraft,
  onDuplicateDraft,
  onDeleteDraft,
  savingDraft,
  userEmail,
}) {
  const { toast } = useToast();
  const [previewDevice, setPreviewDevice] = useState('desktop'); // 'desktop' | 'mobile'
  const [previewHtml, setPreviewHtml] = useState('');
  const [previewError, setPreviewError] = useState(false);

  // Aperçu live débouncé à la volée dès que le sujet, pré-header ou les blocs changent.
  useEffect(() => {
    const timer = setTimeout(() => {
      api.post('/admin/email/preview', {
        subject: draft.subject || 'Aperçu Cazalia',
        preheader: draft.preheader || '',
        blocks: draft.blocks || [],
      })
        .then((r) => { setPreviewHtml(r.html); setPreviewError(false); })
        .catch(() => setPreviewError(true));
    }, 300);
    return () => clearTimeout(timer);
  }, [draft.subject, draft.preheader, draft.blocks]);

  const updateBlock = (idx, patch) => {
    const next = draft.blocks.map((b, i) => (i === idx ? { ...b, ...patch } : b));
    onChange({ ...draft, blocks: next });
  };

  const moveBlock = (idx, dir) => {
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= draft.blocks.length) return;
    const next = [...draft.blocks];
    [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
    onChange({ ...draft, blocks: next });
  };

  const duplicateBlock = (idx) => {
    const copy = structuredClone(draft.blocks[idx]);
    const next = [...draft.blocks];
    next.splice(idx + 1, 0, copy);
    onChange({ ...draft, blocks: next });
  };

  const removeBlock = (idx) => {
    onChange({ ...draft, blocks: draft.blocks.filter((_, i) => i !== idx) });
  };

  const addBlock = (type) => {
    onChange({ ...draft, blocks: [...draft.blocks, createEmptyBlock(type)] });
  };

  const insertFirstNameInSubject = () => {
    if ((draft.subject || '').includes('{{first_name}}')) return;
    onChange({ ...draft, subject: `${draft.subject ? `${draft.subject} ` : ''}{{first_name}}` });
  };

  const sendTestEmail = async () => {
    try {
      const r = await api.post('/admin/email/send-test', {
        subject: draft.subject,
        preheader: draft.preheader,
        blocks: draft.blocks,
      });
      if (r.ok) {
        toast.ok('E-mail [TEST] envoyé', `Consultez votre boîte ${r.to} pour vérifier le rendu réel.`);
      } else {
        toast.error('Échec de l’envoi test', r.error || msg(r.reason));
        throw new Error(r.error || r.reason || 'test_failed');
      }
    } catch (err) {
      if (err?.code) toast.error('Échec de l’envoi test', msg(err.code));
      throw err;
    }
  };

  const canSendTest = Boolean(draft.subject?.trim() && draft.blocks?.length > 0);

  return (
    <div>
      {/* ── Barre de brouillons & modèles de départ ───────────────────────────── */}
      <div style={{
        padding: 12,
        borderRadius: 12,
        background: 'rgba(64, 86, 106, 0.05)',
        border: '1px solid var(--line)',
        marginBottom: 16,
      }}>
        <div className="flex-between" style={{ gap: 10, flexWrap: 'wrap', marginBottom: campaigns.length ? 10 : 0 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>Nouveau modèle :</span>
            <button type="button" className="outline small" onClick={() => onNewStarter('newsletter')}>
              <IconPlus size={14} /> {KIND_LABELS.newsletter}
            </button>
            <button type="button" className="outline small" onClick={() => onNewStarter('important')}>
              <IconPlus size={14} /> {KIND_LABELS.important}
            </button>
            <button type="button" className="outline small" onClick={() => onNewStarter('announcement')}>
              <IconPlus size={14} /> {KIND_LABELS.announcement}
            </button>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <ActionButton
              className="outline"
              onClick={onSaveDraft}
              disabled={savingDraft || !draft.title?.trim()}
              loadingLabel="Enregistrement…"
              successLabel="Brouillon enregistré"
            >
              <IconEdit size={14} /> {draft.id ? 'Mettre à jour le brouillon' : 'Enregistrer en brouillon'}
            </ActionButton>
            {draft.id && (
              <ActionButton
                className="outline"
                onClick={() => onDuplicateDraft(draft.id)}
                loadingLabel="Duplication…"
                successLabel="Dupliqué"
              >
                <IconCopy size={14} /> Dupliquer
              </ActionButton>
            )}
          </div>
        </div>

        {campaigns.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>Brouillons &amp; envois récents :</span>
            {campaigns.slice(0, 8).map((c) => {
              const active = draft.id === c.id;
              return (
                <span
                  key={c.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 10px',
                    borderRadius: 999,
                    fontSize: 12,
                    border: active ? '1px solid var(--navy)' : '1px solid var(--line)',
                    background: active ? 'var(--navy)' : '#fff',
                    color: active ? '#fff' : 'var(--ink)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onLoadCampaign(c)}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      color: 'inherit',
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                      boxShadow: 'none',
                      fontSize: 12,
                    }}
                  >
                    {c.title}
                    {c.status === 'sent' ? ` · envoyé (${c.last_sent_count})` : ' · brouillon'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteDraft(c.id)}
                    aria-label={`Supprimer ${c.title}`}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      color: 'inherit',
                      opacity: 0.75,
                      cursor: 'pointer',
                      boxShadow: 'none',
                      display: 'inline-flex',
                    }}
                  >
                    <IconX size={12} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Éditeur 2 colonnes : Composition à gauche, Aperçu & Test à droite ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
        gap: 18,
        alignItems: 'start',
      }}>
        {/* Colonne gauche : champs & blocs */}
        <div>
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label>Nom du brouillon (interne)</label>
              <input
                value={draft.title || ''}
                onChange={(e) => onChange({ ...draft, title: e.target.value })}
                placeholder="ex. Newsletter décembre 2026"
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label>Type</label>
              <select
                value={normalizeEmailKind(draft.kind)}
                onChange={(e) => onChange({ ...draft, kind: e.target.value })}
              >
                {Object.entries(KIND_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>{lbl}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <div className="flex-between">
              <label style={{ marginBottom: 0 }}>Objet de l&apos;e-mail</label>
              <button
                type="button"
                className="outline small"
                style={{ fontSize: 11, padding: '2px 8px' }}
                onClick={insertFirstNameInSubject}
              >
                + Prénom
              </button>
            </div>
            <input
              value={draft.subject || ''}
              onChange={(e) => onChange({ ...draft, subject: e.target.value })}
              placeholder="ex. Les nouveautés de Cazalia ce mois-ci"
            />
          </div>

          <div className="field">
            <label>
              Pré-header <span className="muted">(texte d&apos;aperçu affiché à côté de l&apos;objet)</span>
            </label>
            <input
              value={draft.preheader || ''}
              onChange={(e) => onChange({ ...draft, preheader: e.target.value })}
              placeholder="ex. Retrouvez le programme du mois et les nouveaux créneaux."
            />
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="flex-between" style={{ marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>Blocs du message ({draft.blocks.length})</strong>
              <span className="muted" style={{ fontSize: 11 }}>Charte Cazalia appliquée automatiquement</span>
            </div>

            {draft.blocks.map((b, idx) => (
              <div
                key={idx}
                style={{
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 10,
                  background: 'rgba(255,255,255,0.8)',
                }}
              >
                <div className="flex-between" style={{ marginBottom: b.type === 'divider' ? 0 : 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)' }}>
                    {BLOCK_LABELS[b.type] || b.type}
                  </span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" className="outline small" style={{ padding: '2px 7px', fontSize: 12 }} disabled={idx === 0} onClick={() => moveBlock(idx, -1)} title="Monter">↑</button>
                    <button type="button" className="outline small" style={{ padding: '2px 7px', fontSize: 12 }} disabled={idx === draft.blocks.length - 1} onClick={() => moveBlock(idx, 1)} title="Descendre">↓</button>
                    <button type="button" className="outline small" style={{ padding: '2px 7px', fontSize: 12 }} onClick={() => duplicateBlock(idx)} title="Dupliquer ce bloc">
                      <IconCopy size={12} />
                    </button>
                    <button type="button" className="outline small" style={{ padding: '2px 7px', fontSize: 12, color: 'var(--red)' }} onClick={() => removeBlock(idx)} title="Supprimer ce bloc">
                      <IconTrash size={12} />
                    </button>
                  </div>
                </div>

                {b.type === 'heading' && (
                  <>
                    <div className="field" style={{ marginBottom: 6 }}>
                      <input
                        value={b.eyebrow || ''}
                        onChange={(e) => updateBlock(idx, { eyebrow: e.target.value })}
                        placeholder="Sur-titre optionnel (ex. Actualités, Événement…)"
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <input
                        value={b.text || ''}
                        onChange={(e) => updateBlock(idx, { text: e.target.value })}
                        placeholder="Titre principal"
                      />
                    </div>
                  </>
                )}

                {b.type === 'paragraph' && (
                  <div className="field" style={{ marginBottom: 0 }}>
                    <textarea
                      rows={3}
                      value={b.text || ''}
                      onChange={(e) => updateBlock(idx, { text: e.target.value })}
                      placeholder="Rédigez votre paragraphe… Utilisez {{first_name}} pour personnaliser avec le prénom."
                    />
                    <div style={{ marginTop: 4, display: 'flex', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="outline small"
                        style={{ fontSize: 11, padding: '2px 8px' }}
                        onClick={() => updateBlock(idx, { text: `${b.text ? `${b.text} ` : ''}{{first_name}}` })}
                      >
                        + Insérer {'{{first_name}}'}
                      </button>
                    </div>
                  </div>
                )}

                {b.type === 'callout' && (
                  <>
                    <div className="row" style={{ marginBottom: 6 }}>
                      <div className="field" style={{ flex: 2, marginBottom: 0 }}>
                        <input
                          value={b.title || ''}
                          onChange={(e) => updateBlock(idx, { title: e.target.value })}
                          placeholder="Titre de l’encart"
                        />
                      </div>
                      <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                        <select value={b.tone || 'info'} onChange={(e) => updateBlock(idx, { tone: e.target.value })}>
                          <option value="info">Bleu Cazalia</option>
                          <option value="accent">Terracotta</option>
                          <option value="success">Vert succès</option>
                        </select>
                      </div>
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <textarea
                        rows={2}
                        value={b.text || ''}
                        onChange={(e) => updateBlock(idx, { text: e.target.value })}
                        placeholder="Contenu de l’encart (date, lieu, info pratique…)"
                      />
                    </div>
                  </>
                )}

                {b.type === 'button' && (
                  <>
                    <div className="row" style={{ marginBottom: 4 }}>
                      <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                        <input
                          value={b.label || ''}
                          onChange={(e) => updateBlock(idx, { label: e.target.value })}
                          placeholder="Texte du bouton"
                        />
                      </div>
                      <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                        <input
                          value={b.url || ''}
                          onChange={(e) => updateBlock(idx, { url: e.target.value })}
                          placeholder="https://… ou {{dashboard_url}}"
                        />
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11 }}>
                      <span className="muted">Liens rapides :</span>
                      <button type="button" className="outline small" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => updateBlock(idx, { url: '{{dashboard_url}}' })}>Espace membre</button>
                      <button type="button" className="outline small" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => updateBlock(idx, { url: '/tarifs' })}>Tarifs</button>
                      <button type="button" className="outline small" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => updateBlock(idx, { url: '/reserver' })}>Réserver</button>
                    </div>
                  </>
                )}

                {b.type === 'list' && (
                  <>
                    <div className="field" style={{ marginBottom: 6 }}>
                      <input
                        value={b.title || ''}
                        onChange={(e) => updateBlock(idx, { title: e.target.value })}
                        placeholder="Titre de la liste (optionnel)"
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <textarea
                        rows={3}
                        value={(b.items || []).join('\n')}
                        onChange={(e) => updateBlock(idx, { items: e.target.value.split('\n') })}
                        placeholder="Un élément par ligne…"
                      />
                    </div>
                  </>
                )}

                {b.type === 'signature' && (
                  <div className="field" style={{ marginBottom: 0 }}>
                    <textarea
                      rows={2}
                      value={b.text || ''}
                      onChange={(e) => updateBlock(idx, { text: e.target.value })}
                      placeholder="Signature de fin…"
                    />
                  </div>
                )}
              </div>
            ))}

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
              <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>+ Ajouter :</span>
              {Object.entries(BLOCK_LABELS).map(([type, label]) => (
                <button key={type} type="button" className="outline small" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => addBlock(type)}>
                  + {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Colonne droite : Aperçu Desktop / Mobile + Envoi de test [TEST] */}
        <div style={{
          border: '1px solid var(--line)',
          borderRadius: 12,
          padding: 12,
          background: 'rgba(255,255,255,0.65)',
        }}>
          <div className="flex-between" style={{ marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconSparkles size={14} /> Aperçu fidèle
            </strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className={previewDevice === 'desktop' ? 'small' : 'outline small'}
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setPreviewDevice('desktop')}
              >
                Desktop
              </button>
              <button
                type="button"
                className={previewDevice === 'mobile' ? 'small' : 'outline small'}
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setPreviewDevice('mobile')}
              >
                Mobile
              </button>
            </div>
          </div>

          {previewError ? (
            <p className="muted" style={{ fontSize: 12 }}>Impossible de générer l&apos;aperçu.</p>
          ) : (
            <div style={{
              display: 'flex',
              justifyContent: 'center',
              background: '#eef1f5',
              borderRadius: 10,
              padding: 8,
              border: '1px solid var(--line)',
            }}>
              <iframe
                title="Aperçu e-mail Cazalia"
                srcDoc={previewHtml}
                style={{
                  width: previewDevice === 'mobile' ? 375 : '100%',
                  maxWidth: '100%',
                  height: 500,
                  border: 0,
                  borderRadius: 8,
                  background: '#fff',
                  transition: 'width 0.2s ease',
                }}
              />
            </div>
          )}

          <div style={{
            marginTop: 12,
            paddingTop: 12,
            borderTop: '1px solid var(--line)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}>
            <span className="muted" style={{ fontSize: 12 }}>
              Reçoit un vrai e-mail préfixé <code>[TEST]</code> sur {userEmail || 'votre adresse admin'}.
            </span>
            <ActionButton
              className="outline"
              onClick={sendTestEmail}
              disabled={!canSendTest}
              loadingLabel="Envoi test…"
              successLabel="Test envoyé !"
            >
              <IconMail size={14} /> Envoyer un test [TEST]
            </ActionButton>
          </div>
        </div>
      </div>
    </div>
  );
}
