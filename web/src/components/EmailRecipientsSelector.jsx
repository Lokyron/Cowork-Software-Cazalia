import { useMemo, useState } from 'react';
import { IconSearch, IconX } from './Icons.jsx';

export const EMAIL_TYPE_LABELS = {
  newsletter: 'Newsletter',
  important: 'Communication importante',
  announcement: 'Information générale / Annonce',
};

export const EMAIL_TYPE_DESCRIPTIONS = {
  newsletter: 'Actualités envoyées aux abonnés newsletter (opt-in marketing).',
  important: 'Note d’information : tarifs, organisation, fermeture, règlement…',
  announcement: 'Événement, atelier, nouveauté…',
};

export const SUBSCRIPTION_TIERS = [
  { id: 'ESSENTIEL', label: 'Essentiel' },
  { id: 'CONFORT', label: 'Confort' },
  { id: 'PREMIUM', label: 'Premium' },
];

export function createEmptyTarget() {
  return {
    newsletter_subscribers: false,
    all_members: false,
    subscription_tiers: [],
    user_ids: [],
  };
}

export function normalizeEmailKind(kind) {
  if (kind === 'targeted') return 'announcement';
  if (kind === 'newsletter' || kind === 'important' || kind === 'announcement') return kind;
  return 'newsletter';
}

export function getTargetConstraints(emailType) {
  const type = normalizeEmailKind(emailType);
  if (type === 'newsletter') {
    return {
      allowAllMembers: false,
      allMembersReason: 'Réservé aux abonnés newsletter',
      allowTiers: false,
      tiersReason: 'Réservé aux abonnés newsletter',
      allowNewsletterSubscribers: true,
      newsletterSubscribersReason: null,
    };
  }
  if (type === 'important') {
    return {
      allowAllMembers: true,
      allMembersReason: null,
      allowTiers: true,
      tiersReason: null,
      allowNewsletterSubscribers: false,
      newsletterSubscribersReason: 'Hors inscrits publics newsletter',
    };
  }
  // announcement
  return {
    allowAllMembers: false,
    allMembersReason: 'Réservé aux communications importantes',
    allowTiers: true,
    tiersReason: null,
    allowNewsletterSubscribers: true,
    newsletterSubscribersReason: null,
  };
}

export function sanitizeTargetForEmailType(rawTarget, emailType) {
  const base = {
    newsletter_subscribers: Boolean(rawTarget?.newsletter_subscribers),
    all_members: Boolean(rawTarget?.all_members),
    subscription_tiers: Array.isArray(rawTarget?.subscription_tiers)
      ? rawTarget.subscription_tiers.filter((t) => SUBSCRIPTION_TIERS.some((s) => s.id === t))
      : [],
    user_ids: Array.isArray(rawTarget?.user_ids)
      ? Array.from(new Set(rawTarget.user_ids.map(Number).filter((n) => Number.isFinite(n) && n > 0)))
      : [],
  };

  const c = getTargetConstraints(emailType);
  const removedLabels = [];

  if (!c.allowAllMembers && base.all_members) {
    base.all_members = false;
    removedLabels.push('Tous les membres de la plateforme');
  }
  if (!c.allowTiers && base.subscription_tiers.length > 0) {
    base.subscription_tiers = [];
    removedLabels.push('Membres actifs par formule');
  }
  if (!c.allowNewsletterSubscribers && base.newsletter_subscribers) {
    base.newsletter_subscribers = false;
    removedLabels.push('Tous les abonnés à la newsletter');
  }

  return { nextTarget: base, removedLabels };
}

export function normalizeLoadedTarget(rawTarget, emailType) {
  if (!rawTarget || typeof rawTarget !== 'object') {
    return createEmptyTarget();
  }

  // Compatibilité avec l'ancien format { type: 'subscribers' | 'all' | 'user' | 'users', ... }
  if ('type' in rawTarget && !('all_members' in rawTarget) && !('newsletter_subscribers' in rawTarget)) {
    const legacy = createEmptyTarget();
    if (rawTarget.type === 'all') legacy.all_members = true;
    else if (rawTarget.type === 'subscribers') legacy.subscription_tiers = SUBSCRIPTION_TIERS.map((t) => t.id);
    else if (rawTarget.type === 'user' && rawTarget.user_id) legacy.user_ids = [Number(rawTarget.user_id)];
    else if (rawTarget.type === 'users' && Array.isArray(rawTarget.user_ids)) {
      legacy.user_ids = rawTarget.user_ids.map(Number).filter((n) => Number.isFinite(n) && n > 0);
    }
    return sanitizeTargetForEmailType(legacy, emailType).nextTarget;
  }

  return sanitizeTargetForEmailType(rawTarget, emailType).nextTarget;
}

export function hasAnyTarget(target) {
  if (!target) return false;
  return Boolean(
    target.all_members
    || target.newsletter_subscribers
    || (target.subscription_tiers?.length > 0)
    || (target.user_ids?.length > 0)
  );
}

export function describeTarget(target, members = []) {
  const parts = [];
  if (target?.all_members) parts.push('Tous les membres de la plateforme');
  if (target?.subscription_tiers?.length > 0) {
    const labels = target.subscription_tiers
      .map((id) => SUBSCRIPTION_TIERS.find((t) => t.id === id)?.label || id);
    parts.push(
      labels.length === SUBSCRIPTION_TIERS.length
        ? 'Membres actifs (toutes formules)'
        : `Formule(s) : ${labels.join(', ')}`
    );
  }
  if (target?.newsletter_subscribers) parts.push('Abonnés à la newsletter');
  if (target?.user_ids?.length > 0) {
    const names = target.user_ids.map((id) => {
      const m = members.find((x) => x.id === id);
      return m ? m.display_name : `Membre #${id}`;
    });
    parts.push(
      names.length <= 3
        ? `Sélection manuelle : ${names.join(', ')}`
        : `Sélection manuelle : ${names.length} membre(s)`
    );
  }
  return parts;
}

export default function EmailRecipientsSelector({
  emailType,
  target,
  onChangeTarget,
  members = [],
  variant = 'desktop', // 'desktop' | 'mobile'
}) {
  const [q, setQ] = useState('');
  const constraints = getTargetConstraints(emailType);
  const isNewsletter = normalizeEmailKind(emailType) === 'newsletter';
  const allTiersChecked = SUBSCRIPTION_TIERS.every((t) => target.subscription_tiers.includes(t.id));

  const selectedMembers = useMemo(
    () => target.user_ids.map((id) => members.find((m) => m.id === id) || { id, display_name: `Membre #${id}`, email: '' }),
    [target.user_ids, members]
  );

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    if (!qq) return [];
    return members
      .filter((m) => `${m.display_name} ${m.email}`.toLowerCase().includes(qq) && !target.user_ids.includes(m.id))
      .slice(0, 8);
  }, [members, q, target.user_ids]);

  const toggleAllMembers = (checked) => {
    if (!constraints.allowAllMembers) return;
    onChangeTarget({ ...target, all_members: checked });
  };

  const toggleNewsletterSubscribers = (checked) => {
    if (!constraints.allowNewsletterSubscribers) return;
    onChangeTarget({ ...target, newsletter_subscribers: checked });
  };

  const toggleTier = (tierId) => {
    if (!constraints.allowTiers) return;
    const exists = target.subscription_tiers.includes(tierId);
    const nextTiers = exists
      ? target.subscription_tiers.filter((t) => t !== tierId)
      : [...target.subscription_tiers, tierId];
    onChangeTarget({ ...target, subscription_tiers: nextTiers });
  };

  const toggleAllTiers = () => {
    if (!constraints.allowTiers) return;
    onChangeTarget({
      ...target,
      subscription_tiers: allTiersChecked ? [] : SUBSCRIPTION_TIERS.map((t) => t.id),
    });
  };

  const addMember = (m) => {
    if (isNewsletter && m.notify_marketing === 0) return;
    if (target.user_ids.includes(m.id)) return;
    onChangeTarget({ ...target, user_ids: [...target.user_ids, m.id] });
    setQ('');
  };

  const removeMember = (id) => {
    onChangeTarget({ ...target, user_ids: target.user_ids.filter((x) => x !== id) });
  };

  const isMobile = variant === 'mobile';

  const groupBoxStyle = (disabled) => ({
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: isMobile ? '10px 12px' : '10px 14px',
    borderRadius: 10,
    border: '1px solid var(--line)',
    background: disabled ? 'rgba(64, 86, 106, 0.04)' : 'var(--surface, #fff)',
    opacity: disabled ? 0.6 : 1,
  });

  const checkboxLabelStyle = (disabled) => ({
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: isMobile ? 13 : 13.5,
    fontWeight: 500,
    cursor: disabled ? 'not-allowed' : 'pointer',
    margin: 0,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 1. Groupes par cases à cocher */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--muted)' }}>
          Groupes de destinataires
        </div>

        {/* Tous les membres */}
        <div style={groupBoxStyle(!constraints.allowAllMembers)}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <label style={checkboxLabelStyle(!constraints.allowAllMembers)}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                disabled={!constraints.allowAllMembers}
                checked={target.all_members}
                onChange={(e) => toggleAllMembers(e.target.checked)}
              />
              <span>Tous les membres de la plateforme</span>
            </label>
            {!constraints.allowAllMembers && (
              <span className="muted" style={{ fontSize: 11.5 }}>{constraints.allMembersReason}</span>
            )}
          </div>
        </div>

        {/* Membres actifs par formule */}
        <div style={groupBoxStyle(!constraints.allowTiers)}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: isMobile ? 13 : 13.5, fontWeight: 500 }}>
              Membres actifs par formule
            </span>
            {!constraints.allowTiers ? (
              <span className="muted" style={{ fontSize: 11.5 }}>{constraints.tiersReason}</span>
            ) : (
              <button
                type="button"
                className={isMobile ? 'btn sm outline' : 'outline small'}
                style={{ fontSize: 11.5, padding: '2px 8px' }}
                onClick={toggleAllTiers}
              >
                {allTiersChecked ? 'Tout décocher' : 'Toutes les formules'}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 2 }}>
            {SUBSCRIPTION_TIERS.map((tier) => (
              <label key={tier.id} style={checkboxLabelStyle(!constraints.allowTiers)}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  disabled={!constraints.allowTiers}
                  checked={target.subscription_tiers.includes(tier.id)}
                  onChange={() => toggleTier(tier.id)}
                />
                <span>{tier.label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Tous les abonnés à la newsletter */}
        <div style={groupBoxStyle(!constraints.allowNewsletterSubscribers)}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <label style={checkboxLabelStyle(!constraints.allowNewsletterSubscribers)}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                disabled={!constraints.allowNewsletterSubscribers}
                checked={target.newsletter_subscribers}
                onChange={(e) => toggleNewsletterSubscribers(e.target.checked)}
              />
              <span>Tous les abonnés à la newsletter</span>
            </label>
            {!constraints.allowNewsletterSubscribers && (
              <span className="muted" style={{ fontSize: 11.5 }}>{constraints.newsletterSubscribersReason}</span>
            )}
          </div>
        </div>
      </div>

      {/* 2. Sélection manuelle (1 ou plusieurs membres) */}
      <div>
        <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--muted)', marginBottom: 6 }}>
          Sélection manuelle (1 ou plusieurs membres)
        </div>

        {isMobile ? (
          <div className="search-box" style={{ marginBottom: 6 }}>
            <IconSearch size={15} />
            <input
              placeholder="Rechercher un membre par nom ou e-mail…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        ) : (
          <div style={{ position: 'relative', maxWidth: 440 }}>
            <input
              placeholder="Rechercher un membre par nom ou e-mail…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {filtered.length > 0 && (
              <div className="ac-menu">
                {filtered.map((m) => {
                  const optOutNewsletter = isNewsletter && m.notify_marketing === 0;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className="ac-item"
                      disabled={optOutNewsletter}
                      onClick={() => addMember(m)}
                      style={optOutNewsletter ? { opacity: 0.55, cursor: 'not-allowed', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } : { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                    >
                      <span>
                        {m.display_name} <span className="muted">· {m.email}</span>
                      </span>
                      {optOutNewsletter && (
                        <span className="badge" style={{ fontSize: 10.5 }}>Non abonné newsletter</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {isMobile && filtered.length > 0 && (
          <div className="card" style={{ padding: 6, marginBottom: 8 }}>
            {filtered.map((m) => {
              const optOutNewsletter = isNewsletter && m.notify_marketing === 0;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={optOutNewsletter}
                  onClick={() => addMember(m)}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    width: '100%',
                    textAlign: 'left',
                    padding: '8px 10px',
                    background: 'none',
                    border: 'none',
                    borderBottom: '1px solid var(--line)',
                    fontSize: 12.5,
                    cursor: optOutNewsletter ? 'not-allowed' : 'pointer',
                    opacity: optOutNewsletter ? 0.55 : 1,
                  }}
                >
                  <span>
                    <strong>{m.display_name}</strong>{' '}
                    <span style={{ color: 'var(--muted)' }}>· {m.email}</span>
                  </span>
                  {optOutNewsletter && (
                    <span className="badge" style={{ fontSize: 10 }}>Non abonné newsletter</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {selectedMembers.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            {selectedMembers.map((s) => {
              const optOutNewsletter = isNewsletter && s.notify_marketing === 0;
              return (
                <span key={s.id} className={isMobile ? 'chip active' : 'chip'}>
                  {s.display_name}
                  {optOutNewsletter && ' (Non abonné newsletter)'}
                  <button
                    type="button"
                    className={isMobile ? undefined : 'chip-x'}
                    onClick={() => removeMember(s.id)}
                    aria-label="Retirer"
                    style={isMobile ? { background: 'none', border: 'none', color: '#fff', padding: 0, display: 'inline-flex', cursor: 'pointer' } : undefined}
                  >
                    <IconX size={12} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
