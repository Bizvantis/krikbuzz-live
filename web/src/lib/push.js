// Wicket alerts. Two levels:
//  1. Real Web Push (server sends via VAPID): works with the app closed.
//  2. Fallback: a local notification from the open tab when it's in the background.
import { api } from './api.js';

const b64ToBytes = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export const notificationsSupported = () => 'Notification' in window && 'serviceWorker' in navigator;

export async function enableWicketAlerts() {
  if (!notificationsSupported()) throw new Error('This browser does not support notifications');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notifications were not allowed');
  const reg = await navigator.serviceWorker.ready;
  const { enabled, publicKey } = await api('/api/push/key');
  if (enabled && 'PushManager' in window) {
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }));
    await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), matchId: 'demo' } });
    return 'push';
  }
  return 'local';
}

export async function localWicketNotification(ball) {
  if (!notificationsSupported() || Notification.permission !== 'granted' || !document.hidden) return;
  const reg = await navigator.serviceWorker.ready;
  reg.showNotification(`WICKET! ${ball.wicket.playerOut} is out`, {
    body: `${ball.score.team} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs} ov)`,
    tag: `wicket-${ball.seq}`,
    icon: '/icon-192.png',
  });
}
