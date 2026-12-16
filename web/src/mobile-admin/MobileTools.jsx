import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import ClosuresModal from '../components/ClosuresModal.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  getAdminPushStatus,
  isPushSupported,
  subscribeAdminPush,
  testAdminPush,
  unsubscribeAdminPush,
} from '../lib/pushClient.js';
import {
  IconArrowLeft,
  IconBuilding,
  IconCalendarOff,
  IconClock,
  IconFileText,
  IconImage,
  IconLogOut,
  IconMail,
  IconSettings,
  IconTag,
  IconTrash,
} from '../components/Icons.jsx';

function IconBell({ size = 19 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

export default function MobileTools() {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const { toast } = useToast();

  const [closuresOpen, setClosuresOpen] = useState(false);
  const [counts, setCounts] = useState({
    spaces: null,
    activePromos: null,
    trash: null,
    channel: null,
    version: null,
  });
  const [pushSupported] = useState(() => isPushSupported());
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      api.get('/admin/spaces'),
      api.get('/admin/promos'),
      api.get('/admin/trash'),
      api.get('/admin/update'),
      pushSupported ? getAdminPushStatus() : Promise.resolve(null),
    ]).then(([spRes, prRes, trRes, upRes, puRes]) => {
      if (cancelled) return;
      const spaces = spRes.status === 'fulfilled' ? (spRes.value?.spaces?.length ?? null) : null;
      const activePromos = prRes.status === 'fulfilled'
        ? (prRes.value?.promos || []).filter((p) => p.is_active).length
        : null;
      const trash = trRes.status === 'fulfilled' ? (trRes.value?.items?.length ?? null) : null;
      const channel = upRes.status === 'fulfilled' ? (upRes.value?.channel || null) : null;
      const version = upRes.status === 'fulfilled' ? (upRes.value?.installed?.version || null) : null;
      setCounts({ spaces, activePromos, trash, channel, version });

      if (puRes.status === 'fulfilled' && puRes.value) {
        setPushEnabled(Boolean(puRes.value.subscribed || puRes.value.enabled));
      }
    });
    return () => { cancelled = true; };
  }, [pushSupported]);

  const togglePush = async () => {
    if (!pushSupported || pushBusy) return;
    setPushBusy(true);
    try {
      if (pushEnabled) {
        await unsubscribeAdminPush();
        setPushEnabled(false);
        toast.ok('Alertes Push désactivées');
      } else {
        await subscribeAdminPush();
        setPushEnabled(true);
        toast.ok('Alertes Push activées sur cet appareil');
      }
    } catch (err) {
      if (err?.message === 'PERMISSION_REFUSEE') {
        toast.error('Permission refusée', 'Autorisez les notifications dans les réglages du navigateur.');
      } else if (err?.message === 'PUSH_NON_SUPPORTE') {
        toast.error('Non supporté', 'Les notifications Push ne sont pas supportées sur ce navigateur.');
      } else {
        toast.error('Impossible de modifier les alertes');
      }
    } finally {
      setPushBusy(false);
    }
  };

  const sendPushTest = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      await testAdminPush();
      toast.ok('Notification test envoyée');
    } catch {
      toast.error('Échec de la notification test');
    } finally {
      setPushBusy(false);
    }
  };

  const onLogout = async () => {
    await logout();
    navigate('/');
  };

  return (
    <div>
      <div className="section-head">
        <div className="section-title">Opérations &amp; Offre</div>
      </div>

      <div className="tools-grid">
        <button type="button" className="tool-tile" onClick={() => navigate('/admin/historique')}>
          <div className="tool-ico"><IconClock size={19} /></div>
          <div>
            <strong>Historique</strong>
            <span>Toutes les réservations passées &amp; annulées</span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => navigate('/admin/espaces')}>
          <div className="tool-ico"><IconBuilding size={19} /></div>
          <div>
            <strong>Espaces &amp; Tarifs</strong>
            <span>
              {counts.spaces != null ? `${counts.spaces} espaces · capacités & prix` : 'Capacités, modes & prix'}
            </span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => navigate('/admin/codes-promo')}>
          <div className="tool-ico"><IconTag size={19} /></div>
          <div>
            <strong>Codes promo</strong>
            <span>
              {counts.activePromos != null ? `${counts.activePromos} actif(s) · suivi d'usage` : 'Réductions & statistiques'}
            </span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => navigate('/admin/emails')}>
          <div className="tool-ico"><IconMail size={19} /></div>
          <div>
            <strong>E-mails</strong>
            <span>Brevo/SMTP, modèles &amp; journal</span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => navigate('/admin/facturation')}>
          <div className="tool-ico"><IconFileText size={19} /></div>
          <div>
            <strong>Facturation Qonto</strong>
            <span>Devis, factures &amp; clients Qonto</span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => navigate('/admin/photos')}>
          <div className="tool-ico"><IconImage size={19} /></div>
          <div>
            <strong>Photos</strong>
            <span>Carrousel, Hero &amp; cadrage</span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => setClosuresOpen(true)}>
          <div className="tool-ico"><IconCalendarOff size={19} /></div>
          <div>
            <strong>Fermetures</strong>
            <span>Fermetures &amp; événements spéciaux</span>
          </div>
        </button>
      </div>

      <div className="section-head">
        <div className="section-title">Système &amp; Compte</div>
      </div>

      <div className="tools-grid">
        <button type="button" className="tool-tile" onClick={() => navigate('/admin/corbeille')}>
          <div className="tool-ico"><IconTrash size={19} /></div>
          <div>
            <strong>Corbeille</strong>
            <span>
              {counts.trash != null ? `${counts.trash} élément(s) supprimé(s)` : 'Éléments restaurables 30 j'}
            </span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => navigate('/admin/maj')}>
          <div className="tool-ico"><IconSettings size={19} /></div>
          <div>
            <strong>Mises à jour</strong>
            <span>
              {counts.channel || counts.version
                ? `${counts.channel ? `Canal ${counts.channel}` : ''}${counts.channel && counts.version ? ' · ' : ''}${counts.version ? `v${counts.version}` : ''}`
                : 'Versions & canal système'}
            </span>
          </div>
        </button>

        <button type="button" className="tool-tile" onClick={() => navigate('/mon-espace')}>
          <div className="tool-ico"><IconArrowLeft size={19} /></div>
          <div>
            <strong>Vue membre</strong>
            <span>Accéder à l&apos;interface client</span>
          </div>
        </button>

        <div className="tool-tile" style={{ cursor: pushSupported ? 'default' : 'not-allowed', opacity: pushSupported ? 1 : 0.65 }}>
          <div style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="tool-ico"><IconBell size={19} /></div>
            <button
              type="button"
              className={`switch ${pushEnabled ? 'on' : ''}`}
              onClick={togglePush}
              disabled={!pushSupported || pushBusy}
              aria-label={pushEnabled ? 'Désactiver les alertes Push' : 'Activer les alertes Push'}
              aria-pressed={pushEnabled}
            />
          </div>
          <div>
            <strong>Alertes Push PWA</strong>
            <span>
              {!pushSupported
                ? 'Non supporté sur ce navigateur'
                : pushEnabled
                  ? 'Actives sur cet appareil'
                  : 'Recevoir les alertes mobile'}
            </span>
            {pushEnabled && (
              <button
                type="button"
                className="section-link"
                style={{ fontSize: 11, marginTop: 4, display: 'block' }}
                onClick={sendPushTest}
                disabled={pushBusy}
              >
                Tester l&apos;envoi Push
              </button>
            )}
          </div>
        </div>
      </div>

      <div style={{ marginTop: 18 }}>
        <button type="button" className="btn danger block" onClick={onLogout}>
          <IconLogOut size={16} /> Déconnexion
        </button>
      </div>

      {closuresOpen && (
        <ClosuresModal
          onClose={() => setClosuresOpen(false)}
          onChanged={() => toast.ok('Planning mis à jour')}
        />
      )}
    </div>
  );
}
