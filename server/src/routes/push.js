import { Router } from 'express';
import { requireAdmin } from '../middleware.js';
import {
  getPublicVapidKey,
  getPushStatus,
  removePushSubscription,
  savePushSubscription,
  sendPushToAdmins,
} from '../lib/push.js';

export const pushRouter = Router();

pushRouter.use('/admin/push', requireAdmin);

pushRouter.get('/admin/push/vapid-key', (_req, res) => {
  res.json({ publicKey: getPublicVapidKey() });
});

pushRouter.get('/admin/push/status', (req, res) => {
  res.json(getPushStatus(req.user.id));
});

pushRouter.post('/admin/push/subscribe', (req, res) => {
  try {
    savePushSubscription({
      userId: req.user.id,
      subscription: req.body?.subscription || req.body,
      userAgent: req.get('user-agent') || '',
    });
    res.json({ ok: true, ...getPushStatus(req.user.id) });
  } catch (err) {
    res.status(400).json({ error: err.message || 'SOUSCRIPTION_INVALIDE' });
  }
});

pushRouter.post('/admin/push/unsubscribe', (req, res) => {
  removePushSubscription({
    endpoint: req.body?.endpoint || null,
    userId: req.user.id,
  });
  res.json({ ok: true, ...getPushStatus(req.user.id) });
});

pushRouter.post('/admin/push/test', async (req, res) => {
  const result = await sendPushToAdmins(
    {
      title: 'Cazalia · Test notification',
      body: 'Les alertes push sont bien actives sur ce téléphone.',
      tag: 'cazalia-test',
      url: '/admin/planning',
    },
    { userId: req.user.id }
  );
  res.json({ ok: true, ...result });
});
