import { useEffect, useMemo, useState } from 'react';
import { api, msg } from '../api.js';
import { useAuth } from '../auth.jsx';
import ActionButton from '../components/ActionButton.jsx';
import EmailRecipientsSelector, {
  EMAIL_TYPE_DESCRIPTIONS,
  EMAIL_TYPE_LABELS,
  createEmptyTarget,
  describeTarget,
  hasAnyTarget,
  normalizeEmailKind,
  normalizeLoadedTarget,
  sanitizeTargetForEmailType,
} from '../components/EmailRecipientsSelector.jsx';
import GuidedEmailComposer, { KIND_LABELS, STARTERS } from '../components/GuidedEmailComposer.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconCheckCircle,
  IconEdit,
  IconFileText,
  IconMail,
  IconRefresh,
  IconSearch,
  IconShield,
  IconUsers,
  IconWifi,
  IconX,
} from '../components/Icons.jsx';

export default function MobileEmails() {
  const { user } = useAuth();
  const [settings, setSettings] = useState(null);
  const [arrival, setArrival] = useState(null);
  const [variables, setVariables] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [members, setMembers] = useState([]);
  const [tab, setTab] = useState('manual'); // 'manual' | 'templates' | 'log' | 'settings'

  const loadAll = async () => {
    const s = await api.get('/admin/email/settings');
    setSettings(s);
    setArrival(s.arrival);
    setVariables(s.variables || []);
    setTemplates((await api.get('/admin/email/templates')).templates);
    api.get('/admin/members').then((r) => setMembers(r.members)).catch(() => {});
  };

  useEffect(() => { loadAll().catch(() => {}); }, []);

  if (!settings) {
    return <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>Chargement…</div>;
  }

  const isBrevo = settings.mail?.provider === 'brevo';
  const configured = isBrevo ? (settings.brevo?.configured && !!settings.smtp?.from_email) : settings.smtp?.configured;
  const quota = settings.quota || {};

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span className={`badge ${configured ? 'green' : 'red'}`}>
          {configured ? `${isBrevo ? 'Brevo' : 'SMTP'} configuré` : 'Non configuré'}
        </span>
        <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
          {quota.sentToday ?? 0}{quota.dailyLimit ? ` / ${quota.dailyLimit}` : ''} auj.
        </span>
      </div>

      <div className="chips-scroll" role="tablist" aria-label="Sections e-mails">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'manual'}
          className={`chip ${tab === 'manual' ? 'active' : ''}`}
          onClick={() => setTab('manual')}
        >
          Envoyer
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'templates'}
          className={`chip ${tab === 'templates' ? 'active' : ''}`}
          onClick={() => setTab('templates')}
        >
          Modèles ({templates.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'log'}
          className={`chip ${tab === 'log' ? 'active' : ''}`}
          onClick={() => setTab('log')}
        >
          Journal
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'settings'}
          className={`chip ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          Fournisseur
        </button>
      </div>

      {tab === 'manual' && (
        <MobileManualSection
          templates={templates}
          members={members}
          quota={quota}
          beta={settings.beta}
          userEmail={user?.email}
          onSent={loadAll}
        />
      )}

      {tab === 'templates' && (
        <MobileTemplatesSection templates={templates} variables={variables} onSaved={loadAll} />
      )}

      {tab === 'log' && <MobileLogSection />}

      {tab === 'settings' && (
        <>
          <MobileProviderSection settings={settings} setSettings={setSettings} />
          <MobileArrivalSection arrival={arrival} setArrival={setArrival} />
        </>
      )}
    </div>
  );
}

// ── Envoyer (Éditeur guidé, Template existant, HTML libre) ────────────────────
function cloneStarter(kind) {
  const s = STARTERS[kind] || STARTERS.newsletter;
  return {
    id: null,
    title: s.title,
    kind: s.kind,
    subject: s.subject,
    preheader: s.preheader,
    blocks: structuredClone(s.blocks),
  };
}

function MobileManualSection({ templates, members, quota, beta, userEmail, onSent }) {
  const { toast } = useToast();
  const [composeMode, setComposeMode] = useState('guided'); // 'guided' | 'template' | 'html'
  const [campaigns, setCampaigns] = useState([]);
  const [draft, setDraft] = useState(() => cloneStarter('newsletter'));
  const [savingDraft, setSavingDraft] = useState(false);

  const [manualEmailType, setManualEmailType] = useState('newsletter');
  const [target, setTarget] = useState(() => createEmptyTarget());
  const [audience, setAudience] = useState(null);

  const [code, setCode] = useState(templates.find((t) => t.code === 'manual')?.code || templates[0]?.code || '');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmAllChecked, setConfirmAllChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const emailType = composeMode === 'guided' ? normalizeEmailKind(draft.kind) : manualEmailType;

  const loadCampaigns = () => {
    api.get('/admin/email/campaigns')
      .then((r) => setCampaigns(r.campaigns || []))
      .catch(() => {});
  };
  useEffect(() => { loadCampaigns(); }, []);

  const applyTargetForType = (prevTarget, nextType) => {
    const { nextTarget, removedLabels } = sanitizeTargetForEmailType(prevTarget, nextType);
    if (removedLabels.length > 0) {
      toast.info(
        'Destinataires ajustés',
        `Incompatible avec « ${EMAIL_TYPE_LABELS[nextType]} » : ${removedLabels.join(', ')}.`
      );
    }
    return nextTarget;
  };

  const handleDraftChange = (nextDraft) => {
    const prevKind = normalizeEmailKind(draft.kind);
    const nextKind = normalizeEmailKind(nextDraft.kind);
    if (nextKind !== prevKind) {
      setTarget((prev) => applyTargetForType(prev, nextKind));
    }
    setDraft(nextDraft);
  };

  const handleNewStarter = (kind) => {
    const nextStarter = cloneStarter(kind);
    setTarget((prev) => applyTargetForType(prev, nextStarter.kind));
    setDraft(nextStarter);
  };

  const handleComposeModeChange = (nextMode) => {
    const nextType = nextMode === 'guided' ? normalizeEmailKind(draft.kind) : manualEmailType;
    setTarget((prev) => applyTargetForType(prev, nextType));
    setComposeMode(nextMode);
  };

  const handleManualTypeChange = (nextType) => {
    setManualEmailType(nextType);
    setTarget((prev) => applyTargetForType(prev, nextType));
  };

  useEffect(() => {
    if (!hasAnyTarget(target)) {
      setAudience({
        total: 0,
        eligible: 0,
        opt_out: 0,
        beta_excluded: 0,
        beta_enabled: Boolean(beta?.enabled),
        beta_max_recipients: beta?.max_recipients ?? 15,
        beta_blocked: false,
      });
      return;
    }
    let cancelled = false;
    api.post('/admin/email/audience', { email_type: emailType, target })
      .then((r) => { if (!cancelled) setAudience(r); })
      .catch(() => { if (!cancelled) setAudience(null); });
    return () => { cancelled = true; };
  }, [emailType, target, beta]);

  const saveDraft = async () => {
    setSavingDraft(true);
    try {
      const normalizedKind = normalizeEmailKind(draft.kind);
      const payload = {
        title: draft.title,
        kind: normalizedKind,
        subject: draft.subject,
        preheader: draft.preheader,
        blocks: draft.blocks,
        target,
      };
      const r = draft.id
        ? await api.put(`/admin/email/campaigns/${draft.id}`, payload)
        : await api.post('/admin/email/campaigns', payload);
      setDraft({ ...r.campaign, kind: normalizeEmailKind(r.campaign.kind) });
      loadCampaigns();
      toast.ok('Brouillon enregistré');
    } catch (err) {
      toast.error('Enregistrement impossible', msg(err.code));
      throw err;
    } finally {
      setSavingDraft(false);
    }
  };

  const duplicateDraft = async (id) => {
    try {
      const r = await api.post(`/admin/email/campaigns/${id}/duplicate`, {});
      setDraft({ ...r.campaign, kind: normalizeEmailKind(r.campaign.kind) });
      loadCampaigns();
      toast.ok('Brouillon dupliqué', r.campaign.title);
    } catch (err) {
      toast.error('Duplication impossible', msg(err.code));
      throw err;
    }
  };

  const deleteDraft = async (id) => {
    try {
      await api.delete(`/admin/email/campaigns/${id}`);
      if (draft.id === id) setDraft(cloneStarter('newsletter'));
      loadCampaigns();
      toast.ok('Brouillon supprimé');
    } catch (err) {
      toast.error('Suppression impossible', msg(err.code));
    }
  };

  const loadCampaign = (c) => {
    const nextKind = normalizeEmailKind(c.kind);
    setDraft({
      id: c.id,
      title: c.title,
      kind: nextKind,
      subject: c.subject,
      preheader: c.preheader,
      blocks: c.blocks?.length ? c.blocks : cloneStarter(nextKind).blocks,
    });
    if (c.target) {
      setTarget(normalizeLoadedTarget(c.target, nextKind));
    } else {
      setTarget((prev) => applyTargetForType(prev, nextKind));
    }
  };

  const executeSend = async () => {
    setBusy(true);
    try {
      let payload;
      if (composeMode === 'guided') {
        payload = {
          subject: draft.subject,
          preheader: draft.preheader,
          blocks: draft.blocks,
          kind: emailType,
          email_type: emailType,
          campaign_id: draft.id || undefined,
          target,
        };
      } else if (composeMode === 'template') {
        payload = { code, email_type: emailType, target };
      } else {
        payload = { subject, body_html: body, email_type: emailType, target };
      }
      const r = await api.post('/admin/email/send', payload);
      const base = `${r.sent} envoyé(s), ${r.skipped} exclu(s), ${r.failed} échec(s).`;
      if (r.blocked) {
        toast.warn('Plafond du jour atteint', `${base} ${r.blocked} non envoyé(s) (${r.quota?.sentToday}/${r.quota?.dailyLimit}).`);
      } else {
        toast.ok('Envoi terminé', base);
      }
      setConfirmOpen(false);
      setConfirmAllChecked(false);
      if (!target.all_members && !target.newsletter_subscribers && target.subscription_tiers.length === 0) {
        setTarget((prev) => ({ ...prev, user_ids: [] }));
      }
      loadCampaigns();
      onSent?.();
    } catch (err) {
      toast.error('Envoi impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const hasContent = composeMode === 'guided'
    ? Boolean(draft.subject?.trim() && draft.blocks?.length > 0)
    : composeMode === 'template'
      ? Boolean(code)
      : Boolean(subject.trim() && body.trim());

  const hasAudience = hasAnyTarget(target);
  const eligibleCount = audience?.eligible ?? 0;
  const betaBlocked = Boolean(audience?.beta_blocked);
  const canSend = hasContent && hasAudience && eligibleCount > 0 && !betaBlocked;
  const hasGroups = target.all_members || target.newsletter_subscribers || target.subscription_tiers.length > 0;
  const isBulk = hasGroups || target.user_ids.length > 1 || eligibleCount > 1;
  const targetSummaryParts = useMemo(() => describeTarget(target, members), [target, members]);

  const handleSendClick = () => {
    if (!canSend) return;
    if (isBulk) {
      setConfirmAllChecked(false);
      setConfirmOpen(true);
    } else {
      executeSend();
    }
  };

  return (
    <div>
      <div className="card" style={{ marginBottom: 10 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          <button
            type="button"
            className={`btn sm ${composeMode === 'guided' ? '' : 'outline'}`}
            onClick={() => handleComposeModeChange('guided')}
          >
            <IconEdit size={13} /> Éditeur guidé
          </button>
          <button
            type="button"
            className={`btn sm ${composeMode === 'template' ? '' : 'outline'}`}
            onClick={() => handleComposeModeChange('template')}
          >
            <IconFileText size={13} /> Template
          </button>
          <button
            type="button"
            className={`btn sm ${composeMode === 'html' ? '' : 'outline'}`}
            onClick={() => handleComposeModeChange('html')}
          >
            HTML libre
          </button>
        </div>

        {composeMode === 'guided' && (
          <GuidedEmailComposer
            draft={draft}
            onChange={handleDraftChange}
            campaigns={campaigns}
            onLoadCampaign={loadCampaign}
            onNewStarter={handleNewStarter}
            onSaveDraft={saveDraft}
            onDuplicateDraft={duplicateDraft}
            onDeleteDraft={deleteDraft}
            savingDraft={savingDraft}
            userEmail={userEmail}
          />
        )}

        {(composeMode === 'template' || composeMode === 'html') && (
          <div className="field">
            <label>Type d&apos;e-mail</label>
            <select value={manualEmailType} onChange={(e) => handleManualTypeChange(e.target.value)}>
              {Object.entries(EMAIL_TYPE_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>{lbl}</option>
              ))}
            </select>
            <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4 }}>
              {EMAIL_TYPE_DESCRIPTIONS[manualEmailType]}
            </div>
          </div>
        )}

        {composeMode === 'template' && (
          <div className="field" style={{ marginBottom: 0 }}>
            <label>Template transactionnel ou manuel</label>
            <select value={code} onChange={(e) => setCode(e.target.value)}>
              {templates.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
            </select>
          </div>
        )}

        {composeMode === 'html' && (
          <>
            <div className="field">
              <label>Objet</label>
              <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Objet de l'e-mail…" />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>Corps HTML</label>
              <textarea
                rows={6}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
              />
            </div>
          </>
        )}
      </div>

      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13.5, color: 'var(--navy)' }}>
            <IconUsers size={16} /> Destinataires &amp; envoi
          </div>
          <span className="badge" style={{ fontSize: 11 }}>
            {EMAIL_TYPE_LABELS[emailType] || KIND_LABELS[emailType]}
          </span>
        </div>

        <div style={{ marginBottom: 12 }}>
          <EmailRecipientsSelector
            emailType={emailType}
            target={target}
            onChangeTarget={setTarget}
            members={members}
            variant="mobile"
          />
        </div>

        {audience && (
          <div
            className="card"
            style={{
              marginBottom: 12,
              background: 'var(--surface-soft)',
              borderLeft: betaBlocked ? '4px solid var(--red)' : '4px solid var(--navy)',
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>
              {audience.eligible} destinataire(s) éligible(s)
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
              {audience.total} destinataire(s) ciblé(s)
              {audience.opt_out > 0 && ` · ${audience.opt_out} opt-out`}
              {audience.beta_excluded > 0 && ` · ${audience.beta_excluded} hors liste bêta`}
            </div>
            {targetSummaryParts.length > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
                Sélection : {targetSummaryParts.join(' · ')}
              </div>
            )}
            {audience.beta_enabled && !betaBlocked && (
              <span className="badge amber" style={{ marginTop: 6 }}>
                <IconShield size={11} /> Bêta · max {audience.beta_max_recipients} dest.
              </span>
            )}
            {betaBlocked && (
              <div style={{ fontSize: 11.5, color: 'var(--red)', fontWeight: 600, marginTop: 5 }}>
                Plafond bêta dépassé ({audience.beta_max_recipients} max). Réduisez la sélection ou utilisez [TEST].
              </div>
            )}
          </div>
        )}

        <ActionButton
          className="btn accent block"
          onClick={handleSendClick}
          disabled={!canSend || busy}
          loadingLabel="Envoi…"
          successLabel="Envoyé !"
          celebrate={!isBulk}
        >
          <IconMail size={15} /> {isBulk ? `Préparer l'envoi (${eligibleCount})` : 'Envoyer'}
        </ActionButton>

        {quota?.dailyLimit > 0 && (
          <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 8, textAlign: 'center' }}>
            Quota marketing restant aujourd&apos;hui : <strong>{quota.marketingRemaining ?? 0}</strong> e-mail(s).
          </div>
        )}
      </div>

      {confirmOpen && (
        <div className="sheet-backdrop open" onClick={() => !busy && setConfirmOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Confirmer l'envoi groupé">
            <div className="sheet-handle" />
            <div className="sheet-header">
              <h2>Confirmer l&apos;envoi groupé</h2>
              <button type="button" className="icon-btn" onClick={() => setConfirmOpen(false)} disabled={busy} aria-label="Fermer">
                <IconX size={16} />
              </button>
            </div>
            <div className="sheet-body">
              <p style={{ margin: '0 0 10px', fontSize: 13 }}>
                Vous allez envoyer cet e-mail à <strong>{eligibleCount} destinataire(s)</strong> éligible(s).
              </p>
              <div className="card" style={{ background: 'var(--surface-soft)', fontSize: 12.5, marginBottom: 12 }}>
                <div><strong>Objet :</strong> {composeMode === 'guided' ? draft.subject : composeMode === 'template' ? `Template ${code}` : subject}</div>
                {composeMode === 'guided' && draft.preheader && (
                  <div style={{ color: 'var(--muted)', marginTop: 3 }}><strong>Pré-header :</strong> {draft.preheader}</div>
                )}
                <div style={{ color: 'var(--muted)', marginTop: 3 }}>
                  <strong>Type :</strong> {EMAIL_TYPE_LABELS[emailType] || KIND_LABELS[emailType] || emailType}
                </div>
                {targetSummaryParts.length > 0 && (
                  <div style={{ color: 'var(--muted)', marginTop: 4 }}>
                    <strong>Destinataires :</strong>
                    <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                      {targetSummaryParts.map((part, idx) => <li key={idx}>{part}</li>)}
                    </ul>
                  </div>
                )}
              </div>

              {target.all_members && (
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, marginBottom: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto', marginTop: 3 }}
                    checked={confirmAllChecked}
                    onChange={(e) => setConfirmAllChecked(e.target.checked)}
                  />
                  <span>Je confirme vouloir envoyer cet e-mail à toute la base membres éligible ({eligibleCount} personnes).</span>
                </label>
              )}

              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn outline" style={{ flex: 1 }} onClick={() => setConfirmOpen(false)} disabled={busy}>
                  Annuler
                </button>
                <ActionButton
                  className="btn accent"
                  style={{ flex: 1 }}
                  onClick={executeSend}
                  disabled={busy || (target.all_members && !confirmAllChecked)}
                  loadingLabel="Envoi…"
                  successLabel="Envoyé !"
                  celebrate
                >
                  <IconMail size={14} /> Envoyer ({eligibleCount})
                </ActionButton>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Modèles (édition & prévisualisation dans Bottom Sheet) ───────────────────
function MobileTemplatesSection({ templates, variables, onSaved }) {
  const { toast } = useToast();
  const [selectedCode, setSelectedCode] = useState(null);
  const [tpl, setTpl] = useState(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);

  const openTemplate = async (code) => {
    setSelectedCode(code);
    setTpl(null);
    setPreview('');
    try {
      const r = await api.get(`/admin/email/templates/${code}`);
      setTpl(r.template);
    } catch (err) {
      toast.error('Chargement impossible', msg(err.code));
      setSelectedCode(null);
    }
  };

  const doPreview = async () => {
    try {
      const r = await api.post('/admin/email/preview', { subject: tpl.subject, body_html: tpl.body_html });
      setPreview(r.html);
    } catch (err) {
      toast.error('Prévisualisation impossible', msg(err.code));
      throw err;
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/admin/email/templates/${selectedCode}`, { subject: tpl.subject, body_html: tpl.body_html });
      toast.ok('Template enregistré');
      onSaved?.();
    } catch (err) {
      toast.error('Enregistrement impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {templates.map((t) => (
        <div key={t.code} className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 13.5, color: 'var(--navy)' }}>{t.label}</strong>
              <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>{t.code}</div>
            </div>
            <button type="button" className="btn outline sm" onClick={() => openTemplate(t.code)}>
              Éditer / Aperçu
            </button>
          </div>
        </div>
      ))}

      {selectedCode && (
        <div className="sheet-backdrop open" onClick={() => setSelectedCode(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Éditer le modèle">
            <div className="sheet-handle" />
            <div className="sheet-header">
              <h2>{templates.find((t) => t.code === selectedCode)?.label || selectedCode}</h2>
              <button type="button" className="icon-btn" onClick={() => setSelectedCode(null)} aria-label="Fermer">
                <IconX size={16} />
              </button>
            </div>
            <div className="sheet-body">
              {!tpl ? (
                <p style={{ fontSize: 13, color: 'var(--muted)' }}>Chargement du modèle…</p>
              ) : (
                <>
                  <div className="field">
                    <label>Sujet</label>
                    <input value={tpl.subject} onChange={(e) => setTpl({ ...tpl, subject: e.target.value })} />
                  </div>
                  <div className="field">
                    <label>Corps HTML</label>
                    <textarea
                      rows={10}
                      value={tpl.body_html}
                      onChange={(e) => setTpl({ ...tpl, body_html: e.target.value })}
                      style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}
                    />
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 12, lineHeight: 1.5 }}>
                    Variables : {variables.map(([k]) => <code key={k} style={{ marginRight: 5 }}>{`{{${k}}}`}</code>)}
                    {' '}· <code>{'{{wifi_block}}'}</code>
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                    <ActionButton className="btn accent" style={{ flex: 1 }} onClick={save} disabled={busy} loadingLabel="…" successLabel="Enregistré !">
                      <IconCheckCircle size={14} /> Enregistrer
                    </ActionButton>
                    <ActionButton className="btn outline" style={{ flex: 1 }} onClick={doPreview} loadingLabel="…" successLabel="Prêt">
                      <IconFileText size={14} /> Prévisualiser
                    </ActionButton>
                  </div>
                  {preview && (
                    <iframe
                      title="preview"
                      srcDoc={preview}
                      style={{ width: '100%', height: 360, border: '1px solid var(--line)', borderRadius: 12, background: '#fff' }}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Journal des envois (recherche, statut, pagination) ──────────────────────
const LOG_PAGE_SIZE = 50;

const STY = {
  sent: 'grey',
  delivered: 'green',
  deferred: 'amber',
  skipped: 'amber',
  failed: 'red',
  error: 'red',
  bounced: 'red',
  blocked: 'red',
  spam: 'red',
  unsubscribed: 'amber',
};

const LABEL = {
  sent: 'accepté',
  delivered: 'remis',
  deferred: 'différé',
  skipped: 'non envoyé',
  failed: 'échec',
  error: 'erreur fournisseur',
  bounced: 'rejeté',
  blocked: 'bloqué',
  spam: 'signalé en spam',
  unsubscribed: 'désabonné',
};

const TEMPLATE_LABEL = {
  newsletter: 'Newsletter',
  announcement: 'Annonce / Événement',
  targeted: 'Message ciblé',
  campaign_test: 'Test éditeur [TEST]',
  mail_test: 'Test config',
  manual: 'Envoi manuel',
};

function MobileLogSection() {
  const [log, setLog] = useState(null);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      const params = new URLSearchParams({ limit: String(LOG_PAGE_SIZE), offset: String(offset) });
      if (query.trim()) params.set('email', query.trim());
      if (status) params.set('status', status);
      api.get(`/admin/email/log?${params}`)
        .then((r) => { setLog(r.log); setTotal(r.total); setLoadError(false); })
        .catch(() => { setLog([]); setTotal(0); setLoadError(true); });
    }, 250);
    return () => clearTimeout(t);
  }, [query, status, offset, reloadKey]);

  if (!log) {
    return <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>Chargement du journal…</div>;
  }

  const pageEnd = Math.min(offset + LOG_PAGE_SIZE, total);
  const hasFilter = Boolean(query.trim() || status);

  return (
    <div>
      <div className="search-box">
        <IconSearch size={15} />
        <input
          type="search"
          placeholder="Rechercher par adresse e-mail…"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOffset(0); }}
        />
      </div>

      <div className="field">
        <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} aria-label="Filtrer par statut">
          <option value="">Tous les statuts</option>
          {Object.entries(LABEL).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </div>

      {loadError && (
        <div className="card" style={{ borderLeft: '4px solid var(--red)', marginBottom: 10 }}>
          <div style={{ fontSize: 12.5, color: 'var(--red)', marginBottom: 6 }}>Impossible de charger le journal.</div>
          <button type="button" className="btn outline sm" onClick={() => setReloadKey((k) => k + 1)}>
            <IconRefresh size={13} /> Réessayer
          </button>
        </div>
      )}

      {log.length === 0 && !loadError ? (
        <div className="card" style={{ color: 'var(--muted)', fontSize: 13 }}>
          {hasFilter ? (
            <>
              Aucun envoi ne correspond à ce filtre.{' '}
              <button type="button" className="section-link" onClick={() => { setQuery(''); setStatus(''); setOffset(0); }}>
                Effacer les filtres
              </button>
            </>
          ) : 'Aucun envoi.'}
        </div>
      ) : (
        log.map((l) => (
          <div key={l.id} className="card" style={{ padding: '11px 13px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 12.5, color: 'var(--navy)', wordBreak: 'break-all' }}>{l.to_email}</strong>
              <span className={`badge ${STY[l.status] || 'grey'}`}>{LABEL[l.status] || l.status}</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink)', marginTop: 4 }}>
              {TEMPLATE_LABEL[l.template_code] || l.template_code || '-'}
              {l.subject ? ` · ${l.subject}` : ''}
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>
              {new Date(`${l.created_at}Z`).toLocaleString('fr-FR')} · {l.provider || '-'}
            </div>
            {l.error && (
              <div style={{ fontSize: 11, color: 'var(--red)', marginTop: 4 }}>
                {msg(l.error) !== 'Une erreur est survenue.' ? msg(l.error) : l.error}
              </div>
            )}
          </div>
        ))
      )}

      {total > 0 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>{offset + 1}-{pageEnd} sur {total}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn outline sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LOG_PAGE_SIZE))}>
              Précédent
            </button>
            <button type="button" className="btn outline sm" disabled={pageEnd >= total} onClick={() => setOffset(offset + LOG_PAGE_SIZE)}>
              Suivant
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Fournisseur (Brevo / SMTP + quota + test + consignes d'arrivée) ──────────
function MobileProviderSection({ settings, setSettings }) {
  const { toast } = useToast();
  const { smtp, brevo, mail, quota } = settings;
  const [f, setF] = useState({ ...smtp, pass: '' });
  const [m, setM] = useState({ ...mail });
  const [apiKey, setApiKey] = useState('');
  const [listId, setListId] = useState(brevo.newsletter_list_id ?? '');
  const [contactsListId, setContactsListId] = useState(brevo.contacts_list_id ?? '');
  const [webhook, setWebhook] = useState(null);
  const [busy, setBusy] = useState(false);

  const set = (k) => (e) => setF((c) => ({ ...c, [k]: e.target.value }));
  const setMail = (k) => (e) => setM((c) => ({ ...c, [k]: e.target.value }));
  const isBrevo = m.provider === 'brevo';
  const configured = isBrevo ? (brevo.configured && !!smtp.from_email) : smtp.configured;

  const apply = (r) => {
    setSettings((c) => ({ ...c, ...r, arrival: c.arrival, variables: c.variables }));
    setF({ ...r.smtp, pass: '' });
    setM({ ...r.mail });
    setApiKey('');
    if (r.brevo) {
      setListId(r.brevo.newsletter_list_id ?? '');
      setContactsListId(r.brevo.contacts_list_id ?? '');
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const body = { smtp: f, mail: m };
      const brevoBody = {};
      if (apiKey.trim()) brevoBody.api_key = apiKey.trim();
      brevoBody.newsletter_list_id = listId === '' ? null : Number(listId);
      brevoBody.contacts_list_id = contactsListId === '' ? null : Number(contactsListId);
      body.brevo = brevoBody;
      apply(await api.put('/admin/email/settings', body));
      toast.ok('Configuration enregistrée');
    } catch (err) {
      toast.error('Enregistrement impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const r = await api.post('/admin/email/test', {});
      if (r.ok) {
        toast.ok('E-mail de test envoyé', `Envoyé à ${r.to}${r.account ? ` (Brevo : ${r.account})` : ''}.`);
      } else {
        toast.error('Échec de l’envoi test', r.error || msg(r.reason));
        throw new Error(r.error || r.reason || 'test_failed');
      }
    } catch (err) {
      if (err?.code) toast.error('Échec de l’envoi test', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const syncNewsletter = async () => {
    setBusy(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés',
        `${r.synced}/${r.total} membres (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} échec(s)` : ''}.`,
      );
    } catch (err) {
      toast.error('Synchronisation impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const makeWebhook = async () => {
    setBusy(true);
    try {
      const r = await api.post('/admin/email/brevo/webhook', {});
      setWebhook(r);
      if (r.declared) toast.ok('Webhook déclaré chez Brevo');
      else toast.warn('Webhook généré', msg(r.warning));
    } catch (err) {
      toast.error('Erreur webhook', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <strong style={{ fontSize: 14, color: 'var(--navy)' }}>Fournisseur d&apos;envoi</strong>
        <span className={`badge ${configured ? 'green' : 'red'}`}>{configured ? 'configuré' : 'non configuré'}</span>
      </div>

      <div className="field">
        <label>Fournisseur</label>
        <select value={m.provider} onChange={setMail('provider')}>
          <option value="smtp">Serveur SMTP</option>
          <option value="brevo">Brevo (API, hébergé en UE)</option>
        </select>
      </div>

      <div className="row-2">
        <div className="field">
          <label>Nom expéditeur</label>
          <input value={f.from_name || ''} onChange={set('from_name')} placeholder="Cazalia" />
        </div>
        <div className="field">
          <label>E-mail expéditeur</label>
          <input type="email" value={f.from_email || ''} onChange={set('from_email')} placeholder="no-reply@cazalia.fr" />
        </div>
      </div>

      {isBrevo ? (
        <>
          <div className="field">
            <label>Clé API Brevo {brevo.has_api_key && <span style={{ fontWeight: 400 }}>(déjà définie)</span>}</label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={brevo.has_api_key ? '•••••• (vide = conserver)' : 'xkeysib-…'}
            />
          </div>

          <div className="row-2">
            <div className="field">
              <label>ID liste contacts</label>
              <input type="number" min="1" value={contactsListId} onChange={(e) => setContactsListId(e.target.value)} placeholder="ex. 2" />
            </div>
            <div className="field">
              <label>ID liste newsletter</label>
              <input type="number" min="1" value={listId} onChange={(e) => setListId(e.target.value)} placeholder="ex. 3" />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <ActionButton className="btn outline sm" onClick={makeWebhook} disabled={busy || !brevo.has_api_key} loadingLabel="…" successLabel="Activé">
              <IconRefresh size={13} /> {brevo.has_webhook_token ? 'Régénérer webhook' : 'Suivi délivrabilité'}
            </ActionButton>
            <ActionButton className="btn outline sm" onClick={syncNewsletter} disabled={busy || !brevo.has_api_key} loadingLabel="…" successLabel="Synchronisé" celebrate>
              <IconRefresh size={13} /> Sync Brevo
            </ActionButton>
          </div>

          {webhook && (
            <div className="card" style={{ background: 'var(--surface-soft)', marginBottom: 12, fontSize: 11.5 }}>
              <strong>URL webhook (copiez-la maintenant) :</strong>
              <div className="mono" style={{ wordBreak: 'break-all', marginTop: 4 }}>{webhook.url}</div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="row-2">
            <div className="field">
              <label>Hôte SMTP</label>
              <input value={f.host || ''} onChange={set('host')} placeholder="smtp.exemple.com" />
            </div>
            <div className="field">
              <label>Port</label>
              <input type="number" value={f.port || ''} onChange={set('port')} />
            </div>
          </div>
          <div className="field">
            <label>Sécurité</label>
            <select value={f.secure_mode || 'starttls'} onChange={set('secure_mode')}>
              <option value="starttls">STARTTLS</option>
              <option value="ssl">SSL/TLS</option>
              <option value="none">Aucune</option>
            </select>
          </div>
          <div className="row-2">
            <div className="field">
              <label>Utilisateur</label>
              <input value={f.user || ''} onChange={set('user')} />
            </div>
            <div className="field">
              <label>Mot de passe</label>
              <input
                type="password"
                value={f.pass}
                onChange={set('pass')}
                placeholder={smtp.has_pass ? '•••••• (conserver)' : ''}
              />
            </div>
          </div>
        </>
      )}

      <div className="row-2">
        <div className="field">
          <label>Plafond / jour (0 = ∞)</label>
          <input type="number" min="0" value={m.daily_limit ?? 0} onChange={setMail('daily_limit')} />
        </div>
        <div className="field">
          <label>Réserve transactionnel</label>
          <input type="number" min="0" value={m.marketing_reserve ?? 0} onChange={setMail('marketing_reserve')} />
        </div>
      </div>

      <p style={{ fontSize: 11.5, color: 'var(--muted)', margin: '0 0 12px' }}>
        {quota.dailyLimit
          ? <>Aujourd&apos;hui : <strong>{quota.sentToday} / {quota.dailyLimit}</strong> envois.</>
          : <>Aujourd&apos;hui : <strong>{quota.sentToday}</strong> envois (aucun plafond).</>}
      </p>

      {settings.beta?.enabled && (
        <div className="card" style={{ background: 'var(--surface-soft)', borderLeft: '4px solid var(--amber)', marginBottom: 12, fontSize: 12 }}>
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <IconShield size={14} /> Garde-fous bêta actifs
          </strong>
          <div style={{ color: 'var(--muted)', marginTop: 3 }}>
            Max {settings.beta.max_recipients} destinataires / envoi
            {settings.beta.has_allowlist ? ` · Liste blanche (${settings.beta.allowlist_count})` : ' · [TEST] toujours autorisé'}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <ActionButton className="btn accent" style={{ flex: 1 }} onClick={save} disabled={busy} loadingLabel="…" successLabel="Enregistré !">
          <IconCheckCircle size={14} /> Enregistrer
        </ActionButton>
        <ActionButton className="btn outline" style={{ flex: 1 }} onClick={test} disabled={busy} loadingLabel="…" successLabel="Envoyé !">
          <IconMail size={14} /> E-mail test
        </ActionButton>
      </div>
    </div>
  );
}

function MobileArrivalSection({ arrival, setArrival }) {
  const { toast } = useToast();
  const [f, setF] = useState(arrival || { wifi_ssid: '', instructions: '' });
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.put('/admin/email/settings', { arrival: f });
      setArrival(r.arrival);
      toast.ok('Consignes enregistrées');
    } catch (err) {
      toast.error('Enregistrement impossible', msg(err.code));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <strong style={{ fontSize: 14, color: 'var(--navy)' }}>Consignes d&apos;arrivée &amp; Wi-Fi</strong>
        <IconWifi size={17} style={{ color: 'var(--muted)' }} />
      </div>
      <div className="field">
        <label>Nom du réseau Wi-Fi (SSID)</label>
        <input value={f.wifi_ssid || ''} onChange={(e) => setF((c) => ({ ...c, wifi_ssid: e.target.value }))} />
      </div>
      <div className="field">
        <label>Consignes d&apos;arrivée</label>
        <textarea rows={3} value={f.instructions || ''} onChange={(e) => setF((c) => ({ ...c, instructions: e.target.value }))} />
      </div>
      <ActionButton className="btn block" onClick={save} disabled={busy} loadingLabel="…" successLabel="Enregistré !">
        <IconCheckCircle size={14} /> Enregistrer les consignes
      </ActionButton>
    </div>
  );
}
