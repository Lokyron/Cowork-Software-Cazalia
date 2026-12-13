import { useEffect, useMemo, useState } from 'react';
import { api, msg } from '../api.js';
import ActionButton from '../components/ActionButton.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconClock,
  IconFileText,
  IconMail,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconWifi,
  IconX,
} from '../components/Icons.jsx';

function Section({ title, children, aside }) {
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="flex-between"><h2 style={{ margin: 0 }}>{title}</h2>{aside}</div>
      <div style={{ marginTop: 12 }}>{children}</div>
    </div>
  );
}

export default function AdminEmails() {
  const [settings, setSettings] = useState(null);
  const [arrival, setArrival] = useState(null);
  const [variables, setVariables] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [members, setMembers] = useState([]);
  const [tab, setTab] = useState('templates'); // 'templates' | 'manual' | 'log' | 'settings'

  const loadAll = async () => {
    const s = await api.get('/admin/email/settings');
    setSettings(s); setArrival(s.arrival); setVariables(s.variables || []);
    setTemplates((await api.get('/admin/email/templates')).templates);
    api.get('/admin/members').then((r) => setMembers(r.members)).catch(() => {});
  };
  useEffect(() => { loadAll().catch(() => {}); }, []);

  if (!settings) return <p className="muted">Chargement…</p>;

  const isBrevo = settings.mail?.provider === 'brevo';
  const configured = isBrevo ? (settings.brevo?.configured && !!settings.smtp?.from_email) : settings.smtp?.configured;
  const quota = settings.quota || {};

  return (
    <div className="crm-page">
      <div className="crm-page-header">
        <div>
          <h1>E-mails</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Fournisseur d&apos;envoi, templates, envois manuels et journal de délivrabilité.
          </p>
        </div>
        <div className="crm-header-actions">
          <span className={`badge ${configured ? 'green' : 'red'}`}>
            {configured ? 'Envoi configuré' : 'Non configuré'}
          </span>
        </div>
      </div>

      <div className="crm-kpi-grid">
        <button
          type="button"
          className={`crm-kpi-card ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          <div className="crm-kpi-label"><span>Fournisseur</span><IconSettings size={16} /></div>
          <div className="crm-kpi-val">{isBrevo ? 'Brevo' : 'SMTP'}</div>
          <div className="crm-kpi-sub">{configured ? (settings.smtp?.from_email || 'Prêt') : 'Configuration requise'}</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${tab === 'log' ? 'active' : ''}`}
          onClick={() => setTab('log')}
        >
          <div className="crm-kpi-label"><span>Envois du jour</span><IconMail size={16} /></div>
          <div className="crm-kpi-val">{quota.sentToday ?? 0}</div>
          <div className="crm-kpi-sub">
            {quota.dailyLimit ? `Plafond : ${quota.dailyLimit} / jour` : 'Aucun plafond appliqué'}
          </div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${tab === 'templates' ? 'active' : ''}`}
          onClick={() => setTab('templates')}
        >
          <div className="crm-kpi-label"><span>Templates</span><IconFileText size={16} /></div>
          <div className="crm-kpi-val">{templates.length}</div>
          <div className="crm-kpi-sub">Modèles transactionnels</div>
        </button>

        <button
          type="button"
          className={`crm-kpi-card ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          <div className="crm-kpi-label">
            <span>Délivrabilité</span>
            {settings.brevo?.has_webhook_token ? <IconCheckCircle size={16} /> : <IconAlertTriangle size={16} />}
          </div>
          <div className="crm-kpi-val">
            {isBrevo ? (settings.brevo?.has_webhook_token ? 'Actif' : 'Inactif') : 'SMTP'}
          </div>
          <div className="crm-kpi-sub">
            {isBrevo ? 'Suivi webhook Brevo' : 'Suivi basique'}
          </div>
        </button>
      </div>

      <div className="crm-tabs" role="tablist" aria-label="Sections e-mails">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'templates'}
          className={`crm-tab-btn ${tab === 'templates' ? 'active' : ''}`}
          onClick={() => setTab('templates')}
        >
          <IconFileText size={15} /> Templates
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'manual'}
          className={`crm-tab-btn ${tab === 'manual' ? 'active' : ''}`}
          onClick={() => setTab('manual')}
        >
          <IconMail size={15} /> Envoi manuel
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'log'}
          className={`crm-tab-btn ${tab === 'log' ? 'active' : ''}`}
          onClick={() => setTab('log')}
        >
          <IconClock size={15} /> Journal des envois
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'settings'}
          className={`crm-tab-btn ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          <IconSettings size={15} /> Configuration &amp; test
        </button>
      </div>

      {tab === 'templates' && (
        <TemplatesSection templates={templates} variables={variables} onSaved={loadAll} />
      )}

      {tab === 'manual' && (
        <ManualSection templates={templates} members={members} />
      )}

      {tab === 'log' && (
        <LogSection />
      )}

      {tab === 'settings' && (
        <>
          <ProviderSection settings={settings} setSettings={setSettings} />
          <ArrivalSection arrival={arrival} setArrival={setArrival} />
        </>
      )}
    </div>
  );
}

// ── Fournisseur d'envoi (SMTP ou Brevo) ──────────────────────────────────────
function ProviderSection({ settings, setSettings }) {
  const { toast } = useToast();
  const { smtp, brevo, mail, quota } = settings;
  const [f, setF] = useState({ ...smtp, pass: '' });
  const [m, setM] = useState({ ...mail });
  const [apiKey, setApiKey] = useState('');
  const [listId, setListId] = useState(brevo.newsletter_list_id ?? ''); // liste newsletter Brevo
  const [contactsListId, setContactsListId] = useState(brevo.contacts_list_id ?? ''); // liste contacts globale Brevo
  const [webhook, setWebhook] = useState(null); // URL affichée une seule fois
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((c) => ({ ...c, [k]: e.target.value }));
  const setMail = (k) => (e) => setM((c) => ({ ...c, [k]: e.target.value }));
  const isBrevo = m.provider === 'brevo';
  const configured = isBrevo ? (brevo.configured && !!smtp.from_email) : smtp.configured;

  const apply = (r) => {
    setSettings((c) => ({ ...c, ...r, arrival: c.arrival, variables: c.variables }));
    setF({ ...r.smtp, pass: '' }); setM({ ...r.mail }); setApiKey('');
    if (r.brevo) {
      setListId(r.brevo.newsletter_list_id ?? '');
      setContactsListId(r.brevo.contacts_list_id ?? '');
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const body = { smtp: f, mail: m };
      // Une clé vide CONSERVE celle déjà enregistrée : on ne l'envoie pas.
      const brevoBody = {};
      if (apiKey.trim()) brevoBody.api_key = apiKey.trim();
      brevoBody.newsletter_list_id = listId === '' ? null : Number(listId);
      brevoBody.contacts_list_id = contactsListId === '' ? null : Number(contactsListId);
      body.brevo = brevoBody;
      apply(await api.put('/admin/email/settings', body));
      toast.ok('Configuration enregistrée');
    } catch (err) { toast.error('Enregistrement impossible', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  const test = async () => {
    setBusy(true);
    try {
      const r = await api.post('/admin/email/test', {});
      if (r.ok) {
        toast.ok('E-mail de test envoyé', `Envoyé à ${r.to}${r.account ? ` (compte Brevo : ${r.account})` : ''}.`);
      } else {
        toast.error('Échec de l’envoi test', r.error || msg(r.reason));
        throw new Error(r.error || r.reason || 'test_failed');
      }
    } catch (err) {
      if (err?.code) toast.error('Échec de l’envoi test', msg(err.code));
      throw err;
    } finally { setBusy(false); }
  };

  const syncNewsletter = async () => {
    setBusy(true);
    try {
      const r = await api.post('/admin/email/newsletter/sync', {});
      toast.ok(
        'Contacts & newsletter synchronisés',
        `${r.synced}/${r.total} membres traités (${r.subscribed} abonnés)${r.failed ? `, ${r.failed} en échec` : ''}.`
      );
    } catch (err) { toast.error('Synchronisation impossible', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  const makeWebhook = async () => {
    setBusy(true);
    try {
      const r = await api.post('/admin/email/brevo/webhook', {});
      setWebhook(r);
      if (r.declared) toast.ok('Webhook déclaré chez Brevo', 'Le journal recevra les statuts de délivrabilité.');
      else toast.warn('Webhook généré', msg(r.warning));
    } catch (err) { toast.error('Erreur webhook', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  return (
    <Section
      title="Fournisseur d'envoi"
      aside={<span className={`badge ${configured ? 'green' : 'red'}`}>{configured ? 'configuré' : 'non configuré'}</span>}
    >
      <div className="row">
        <div className="field" style={{ maxWidth: 260 }}><label>Fournisseur</label>
          <select value={m.provider} onChange={setMail('provider')}>
            <option value="smtp">Serveur SMTP</option>
            <option value="brevo">Brevo (API, hébergé en UE)</option>
          </select>
        </div>
        <div className="field"><label>Nom expéditeur</label><input value={f.from_name || ''} onChange={set('from_name')} placeholder="Cazalia" /></div>
        <div className="field"><label>E-mail expéditeur</label><input type="email" value={f.from_email || ''} onChange={set('from_email')} placeholder="no-reply@cazalia.fr" /></div>
      </div>

      {isBrevo ? (
        <>
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label>Clé d&apos;API Brevo {brevo.has_api_key && <span className="muted">(déjà définie)</span>}</label>
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
                placeholder={brevo.has_api_key ? '•••••• (laisser vide pour conserver)' : 'xkeysib-…'} />
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            Le domaine de l&apos;adresse d&apos;expédition doit être authentifié chez Brevo (SPF, DKIM et DMARC),
            sinon les envois sont refusés. L&apos;offre gratuite autorise 300 e-mails par jour.
          </p>
          <div style={{ marginTop: 8 }}>
            <ActionButton className="outline" onClick={makeWebhook} disabled={busy || !brevo.has_api_key} loadingLabel="Configuration…" successLabel="Activé !">
              <IconRefresh size={14} /> {brevo.has_webhook_token ? "Régénérer l'URL de délivrabilité" : "Activer le suivi de délivrabilité"}
            </ActionButton>
            {brevo.has_webhook_token && !webhook && (
              <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>Suivi actif. Régénérer invalide l&apos;URL précédente.</span>
            )}
          </div>
          {webhook && (
            <div className="alert" style={{ marginTop: 8 }}>
              <p style={{ margin: '0 0 6px' }}>
                <strong>URL du webhook - copiez-la maintenant</strong>, elle ne sera plus affichée.
                {webhook.declared
                  ? ' Elle a déjà été déclarée automatiquement chez Brevo.'
                  : ' À coller dans Brevo → Transactionnel → Paramètres → Webhooks.'}
              </p>
              <code style={{ wordBreak: 'break-all', fontSize: 12 }}>{webhook.url}</code>
            </div>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <div className="field">
              <label>ID de la liste contacts globale Brevo (optionnel){' '}
                {brevo.contacts_list_id && <span className="muted">(actuelle : {brevo.contacts_list_id})</span>}
              </label>
              <input type="number" min="1" value={contactsListId} onChange={(e) => setContactsListId(e.target.value)} placeholder="ex. 2" />
            </div>
            <div className="field">
              <label>ID de la liste newsletter Brevo{' '}
                {brevo.newsletter_list_id && <span className="muted">(actuelle : {brevo.newsletter_list_id})</span>}
              </label>
              <input type="number" min="1" value={listId} onChange={(e) => setListId(e.target.value)} placeholder="ex. 3" />
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            <strong>Liste contacts globale (optionnelle) :</strong> tous les comptes utilisateurs sont synchronisés dans Brevo Contacts
            (et ajoutés à cette liste si renseignée) pour les communications liées au compte et à la plateforme (hors marketing).<br />
            <strong>Liste newsletter :</strong> seuls les membres ayant accepté la newsletter (opt-in « Mon compte » ou page publique)
            sont ajoutés à cette liste. Les identifiants se trouvent dans Brevo → Contacts → Listes.
          </p>
          <div style={{ marginTop: 8 }}>
            <ActionButton className="outline" onClick={syncNewsletter} disabled={busy || !brevo.has_api_key} loadingLabel="Synchronisation…" successLabel="Synchronisé !" celebrate>
              <IconRefresh size={14} /> Synchroniser les contacts &amp; abonnés
            </ActionButton>
          </div>
        </>
      ) : (
        <>
          <div className="row">
            <div className="field" style={{ flex: 2 }}><label>Hôte SMTP</label><input value={f.host || ''} onChange={set('host')} placeholder="smtp.exemple.com" /></div>
            <div className="field"><label>Port</label><input type="number" value={f.port || ''} onChange={set('port')} /></div>
            <div className="field"><label>Sécurité</label>
              <select value={f.secure_mode || 'starttls'} onChange={set('secure_mode')}>
                <option value="starttls">STARTTLS</option>
                <option value="ssl">SSL/TLS</option>
                <option value="none">Aucune</option>
              </select>
            </div>
          </div>
          <div className="row">
            <div className="field"><label>Utilisateur</label><input value={f.user || ''} onChange={set('user')} /></div>
            <div className="field"><label>Mot de passe {smtp.has_pass && <span className="muted">(déjà défini)</span>}</label>
              <input type="password" value={f.pass} onChange={set('pass')} placeholder={smtp.has_pass ? '•••••• (laisser vide pour conserver)' : ''} /></div>
          </div>
        </>
      )}

      <div className="row" style={{ marginTop: 4 }}>
        <div className="field" style={{ maxWidth: 200 }}><label>Plafond par jour <span className="muted">(0 = illimité)</span></label>
          <input type="number" min="0" value={m.daily_limit ?? 0} onChange={setMail('daily_limit')} /></div>
        <div className="field" style={{ maxWidth: 260 }}><label>Dont réservé au transactionnel</label>
          <input type="number" min="0" value={m.marketing_reserve ?? 0} onChange={setMail('marketing_reserve')} /></div>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
        {quota.dailyLimit
          ? <>Aujourd&apos;hui : <strong>{quota.sentToday} / {quota.dailyLimit}</strong> envois.
            Les envois commerciaux s&apos;arrêtent à {quota.dailyLimit - quota.marketingReserve} pour garder
            {' '}{quota.marketingReserve} e-mails aux confirmations de réservation et aux mots de passe oubliés.</>
          : <>Aujourd&apos;hui : <strong>{quota.sentToday}</strong> envois. Aucun plafond appliqué.</>}
      </p>

      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <ActionButton onClick={save} disabled={busy} loadingLabel="Enregistrement…" successLabel="Enregistré !">
          <IconCheckCircle size={15} /> Enregistrer
        </ActionButton>
        <ActionButton className="outline" onClick={test} disabled={busy} loadingLabel="Envoi…" successLabel="Envoyé !">
          <IconMail size={15} /> Envoyer un e-mail de test
        </ActionButton>
      </div>
    </Section>
  );
}

// ── Consignes d'arrivée ──────────────────────────────────────────────────────
function ArrivalSection({ arrival, setArrival }) {
  const { toast } = useToast();
  const [f, setF] = useState(arrival);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.put('/admin/email/settings', { arrival: f });
      setArrival(r.arrival); toast.ok('Consignes enregistrées');
    } catch (err) { toast.error('Enregistrement impossible', msg(err.code)); throw err; } finally { setBusy(false); }
  };
  return (
    <Section title="Consignes d'arrivée & réseau Wi-Fi" aside={<IconWifi size={18} className="muted" />}>
      <div className="field"><label>Nom du réseau Wi-Fi (SSID)</label>
        <input value={f.wifi_ssid || ''} onChange={(e) => setF((c) => ({ ...c, wifi_ssid: e.target.value }))} style={{ maxWidth: 320 }} /></div>
      <div className="field"><label>Consignes d&apos;arrivée (affichées sur l&apos;espace client et dans l&apos;e-mail de confirmation)</label>
        <textarea rows={3} value={f.instructions || ''} onChange={(e) => setF((c) => ({ ...c, instructions: e.target.value }))} /></div>
      <ActionButton onClick={save} disabled={busy} loadingLabel="Enregistrement…" successLabel="Enregistré !">
        <IconCheckCircle size={15} /> Enregistrer
      </ActionButton>
    </Section>
  );
}

// ── Templates ────────────────────────────────────────────────────────────────
function TemplatesSection({ templates, variables, onSaved }) {
  const { toast } = useToast();
  const [code, setCode] = useState(templates[0]?.code || '');
  const [tpl, setTpl] = useState(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (code) api.get(`/admin/email/templates/${code}`).then((r) => setTpl(r.template)).catch(() => {}); }, [code]);

  const doPreview = async () => {
    try { const r = await api.post('/admin/email/preview', { subject: tpl.subject, body_html: tpl.body_html }); setPreview(r.html); }
    catch (err) { toast.error('Prévisualisation impossible', msg(err.code)); throw err; }
  };
  const save = async () => {
    setBusy(true);
    try { await api.put(`/admin/email/templates/${code}`, { subject: tpl.subject, body_html: tpl.body_html }); toast.ok('Template enregistré'); onSaved?.(); }
    catch (err) { toast.error('Enregistrement impossible', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  return (
    <Section title="Templates d'e-mails">
      <div className="field" style={{ maxWidth: 360 }}><label>Template</label>
        <select value={code} onChange={(e) => { setCode(e.target.value); setPreview(''); }}>
          {templates.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </select>
      </div>
      {tpl && (
        <>
          <div className="field"><label>Sujet</label><input value={tpl.subject} onChange={(e) => setTpl({ ...tpl, subject: e.target.value })} /></div>
          <div className="field"><label>Corps HTML</label>
            <textarea rows={12} value={tpl.body_html} onChange={(e) => setTpl({ ...tpl, body_html: e.target.value })} style={{ fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12 }} /></div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
            Variables : {variables.map(([k]) => <code key={k} style={{ marginRight: 6 }}>{`{{${k}}}`}</code>)}
            {' '}· <code>{'{{wifi_block}}'}</code> (encart voucher)
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <ActionButton onClick={save} disabled={busy} loadingLabel="Enregistrement…" successLabel="Enregistré !">
              <IconCheckCircle size={15} /> Enregistrer
            </ActionButton>
            <ActionButton className="outline" onClick={doPreview} loadingLabel="Chargement…" successLabel="Aperçu prêt">
              <IconFileText size={15} /> Prévisualiser
            </ActionButton>
          </div>
          {preview && <iframe title="preview" srcDoc={preview} style={{ width: '100%', height: 460, border: '1px solid var(--line)', borderRadius: 10, background: '#fff' }} />}
        </>
      )}
    </Section>
  );
}

// ── Envoi manuel ─────────────────────────────────────────────────────────────
function ManualSection({ templates, members }) {
  const { toast } = useToast();
  const [mode, setMode] = useState('user');       // 'user' | 'users' | 'all'
  const [selected, setSelected] = useState([]);    // [{id, display_name, email}]
  const [q, setQ] = useState('');
  const [useTemplate, setUseTemplate] = useState(true);
  const [code, setCode] = useState(templates.find((t) => t.code === 'manual')?.code || templates[0]?.code || '');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    if (!qq) return [];
    return members.filter((m) => `${m.display_name} ${m.email}`.toLowerCase().includes(qq) && !selected.some((s) => s.id === m.id)).slice(0, 8);
  }, [members, q, selected]);

  const add = (m) => { setSelected((s) => (mode === 'user' ? [m] : [...s, m])); setQ(''); };
  const remove = (id) => setSelected((s) => s.filter((x) => x.id !== id));

  const send = async () => {
    setBusy(true);
    try {
      const target = mode === 'all' ? { type: 'all' } : mode === 'user' ? { type: 'user', user_id: selected[0]?.id } : { type: 'users', user_ids: selected.map((s) => s.id) };
      const payload = useTemplate ? { code, target } : { subject, body_html: body, target };
      const r = await api.post('/admin/email/send', payload);
      const base = `${r.sent} envoyé(s), ${r.skipped} exclu(s) (opt-out), ${r.failed} échec(s).`;
      if (r.blocked) {
        // Arrêt sur plafond : le reste n'est pas perdu, il est à relancer demain.
        toast.warn('Plafond du jour atteint', `${base} ${r.blocked} non envoyé(s) (${r.quota?.sentToday}/${r.quota?.dailyLimit}). Relancez l'envoi demain.`);
      } else {
        toast.ok('Envoi terminé', base);
      }
      setSelected([]);
    } catch (err) { toast.error('Envoi impossible', msg(err.code)); throw err; } finally { setBusy(false); }
  };

  const canSend = (mode === 'all' || selected.length > 0) && (useTemplate ? !!code : subject && body);

  return (
    <Section title="Envoi manuel">
      <div className="field" style={{ maxWidth: 420 }}><label>Destinataires</label>
        <select value={mode} onChange={(e) => { setMode(e.target.value); setSelected([]); }}>
          <option value="user">Un client</option>
          <option value="users">Plusieurs clients</option>
          <option value="all">Tous les membres</option>
        </select>
      </div>

      {mode !== 'all' && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ position: 'relative', maxWidth: 420 }}>
            <input placeholder="Rechercher un client…" value={q} onChange={(e) => setQ(e.target.value)} />
            {filtered.length > 0 && (
              <div className="ac-menu">
                {filtered.map((m) => <button key={m.id} type="button" className="ac-item" onClick={() => add(m)}>{m.display_name} <span className="muted">· {m.email}</span></button>)}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            {selected.map((s) => (
              <span key={s.id} className="chip">
                {s.display_name}
                <button type="button" className="chip-x" onClick={() => remove(s.id)} aria-label="Retirer">
                  <IconX size={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {mode === 'all' && <p className="muted" style={{ fontSize: 13 }}>Envoi à tous les membres ayant accepté les communications.</p>}

      <div className="field"><label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={useTemplate} onChange={(e) => setUseTemplate(e.target.checked)} /> Utiliser un template</label></div>

      {useTemplate ? (
        <div className="field" style={{ maxWidth: 360 }}><label>Template</label>
          <select value={code} onChange={(e) => setCode(e.target.value)}>{templates.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select>
        </div>
      ) : (
        <>
          <div className="field"><label>Sujet</label><input value={subject} onChange={(e) => setSubject(e.target.value)} /></div>
          <div className="field"><label>Corps HTML</label><textarea rows={6} value={body} onChange={(e) => setBody(e.target.value)} style={{ fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12 }} /></div>
        </>
      )}

      <p className="muted" style={{ fontSize: 12 }}>Les clients ayant refusé les communications (opt-out) sont automatiquement exclus.</p>
      <ActionButton onClick={send} disabled={!canSend || busy} loadingLabel="Envoi…" successLabel="Envoyé !" celebrate>
        <IconMail size={15} /> Envoyer
      </ActionButton>
    </Section>
  );
}

// ── Journal ──────────────────────────────────────────────────────────────────
const LOG_PAGE_SIZE = 50;

function LogSection() {
  const [log, setLog] = useState(null);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  // Échec de chargement : distinct d'un filtre qui ne rend rien.
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Recherche différée : un appel par pause de frappe, pas par caractère. Tout
  // changement de filtre ramène à la première page.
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
    return (
      <Section title="Journal des envois">
        <p className="muted">Chargement du journal…</p>
      </Section>
    );
  }

  // 'sent' = accepté par le fournisseur ; les statuts suivants viennent du
  // webhook de délivrabilité et disent ce qui est VRAIMENT arrivé.
  const STY = {
    sent: '', delivered: 'green', deferred: 'amber', skipped: 'amber',
    failed: 'red', error: 'red', bounced: 'red', blocked: 'red', spam: 'red', unsubscribed: 'amber',
  };
  const LABEL = {
    sent: 'accepté', delivered: 'remis', deferred: 'différé', skipped: 'non envoyé',
    failed: 'échec', error: 'erreur fournisseur', bounced: 'rejeté', blocked: 'bloqué', spam: 'signalé en spam', unsubscribed: 'désabonné',
  };
  const pageEnd = Math.min(offset + LOG_PAGE_SIZE, total);
  const hasFilter = Boolean(query.trim() || status);
  return (
    <Section title="Journal des envois">
      <div className="crm-toolbar-row" style={{ marginBottom: 14 }}>
        <div className="crm-search-box">
          <IconSearch size={16} className="crm-search-icon" />
          <input
            type="search"
            placeholder="Rechercher par adresse e-mail…"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setOffset(0); }}
          />
        </div>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} aria-label="Filtrer par statut">
          <option value="">Tous les statuts</option>
          {Object.entries(LABEL).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </div>
      {loadError && (
        <div className="alert error">
          Impossible de charger le journal des envois.{' '}
          <button type="button" className="ghost" onClick={() => setReloadKey((k) => k + 1)}>
            <IconRefresh size={14} /> Réessayer
          </button>
        </div>
      )}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Destinataire</th><th>Template</th><th>Via</th><th>Statut</th></tr></thead>
          <tbody>
            {log.map((l) => (
              <tr key={l.id}>
                <td>{new Date(l.created_at + 'Z').toLocaleString('fr-FR')}</td>
                <td>{l.to_email}</td>
                <td className="muted">{l.template_code || '-'}</td>
                <td className="muted">{l.provider || '-'}</td>
                <td>
                  <span className={`badge ${STY[l.status] ?? ''}`}>{LABEL[l.status] || l.status}</span>
                  {l.error && <span className="muted" style={{ fontSize: 11 }}> · {msg(l.error) !== 'Une erreur est survenue.' ? msg(l.error) : l.error}</span>}
                </td>
              </tr>
            ))}
            {log.length === 0 && !loadError && (
              <tr><td colSpan={5} className="muted">
                {hasFilter ? (
                  <>
                    Aucun envoi ne correspond à ce filtre.{' '}
                    <button type="button" className="ghost" onClick={() => { setQuery(''); setStatus(''); setOffset(0); }}>Effacer les filtres</button>
                  </>
                ) : 'Aucun envoi.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {total > 0 && (
        <div className="flex-between" style={{ marginTop: 12 }}>
          <span className="muted">{offset + 1}-{pageEnd} sur {total}</span>
          <div>
            <button type="button" className="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LOG_PAGE_SIZE))}>Précédent</button>
            {' '}
            <button type="button" className="ghost" disabled={pageEnd >= total} onClick={() => setOffset(offset + LOG_PAGE_SIZE)}>Suivant</button>
          </div>
        </div>
      )}
    </Section>
  );
}
