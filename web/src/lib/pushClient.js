import { api } from '../api.js';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported() {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isStandalonePwa() {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator.standalone === true
  );
}

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

export async function getAdminPushStatus() {
  return api.get('/admin/push/status');
}

export async function subscribeAdminPush() {
  if (!isPushSupported()) throw new Error('PUSH_NON_SUPPORTE');

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('PERMISSION_REFUSEE');

  const reg = await registerServiceWorker();
  await navigator.serviceWorker.ready;

  const { publicKey } = await api.get('/admin/push/vapid-key');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  return api.post('/admin/push/subscribe', { subscription: sub.toJSON() });
}

export async function unsubscribeAdminPush() {
  if (!('serviceWorker' in navigator)) return api.post('/admin/push/unsubscribe', {});
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  const endpoint = sub?.endpoint || null;
  if (sub) await sub.unsubscribe().catch(() => {});
  return api.post('/admin/push/unsubscribe', { endpoint });
}

export async function testAdminPush() {
  return api.post('/admin/push/test', {});
}
