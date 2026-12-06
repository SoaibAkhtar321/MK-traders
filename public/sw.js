/* MK Traders Web Push Service Worker (Single Service Worker — Push Only, No Stale API/Auth Caching) */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function sanitizeNotificationUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '/';
  const trimmed = rawUrl.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    return '/';
  }
  return trimmed;
}

function urlBase64ToUint8Array(base64Url) {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim().slice(0, 140)
      : 'MK Traders Update';
  const body =
    typeof payload.body === 'string' && payload.body.trim()
      ? payload.body.trim().slice(0, 320)
      : 'You have a new order or account notification.';
  const targetUrl = sanitizeNotificationUrl(payload.url);
  const tag =
    typeof payload.tag === 'string' && payload.tag.trim()
      ? payload.tag.trim().slice(0, 80)
      : 'mk-traders-notification';

  const options = {
    body,
    icon: '/assets/images/mk_traders_emblem_1796147041374.jpg',
    badge: '/assets/images/mk_traders_emblem_1796147041374.jpg',
    tag,
    renotify: true,
    data: {
      url: targetUrl,
      orderNumber: typeof payload.orderNumber === 'string' ? payload.orderNumber : null,
      eventType: typeof payload.eventType === 'string' ? payload.eventType : null,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawUrl = event.notification && event.notification.data ? event.notification.data.url : '/';
  const safePath = sanitizeNotificationUrl(rawUrl);
  const destinationUrl = new URL(safePath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          if ('navigate' in client) {
            return client
              .navigate(destinationUrl)
              .then((navigatedClient) => (navigatedClient || client).focus())
              .catch(() => (self.clients.openWindow ? self.clients.openWindow(destinationUrl) : undefined));
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(destinationUrl);
      }
      return undefined;
    }),
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const oldEndpoint =
          event.oldSubscription && typeof event.oldSubscription.endpoint === 'string'
            ? event.oldSubscription.endpoint
            : null;
        let nextSub = event.newSubscription || null;

        if (!nextSub && self.registration && self.registration.pushManager) {
          const configRes = await fetch('/api/push/config', { cache: 'no-store' });
          if (configRes.ok) {
            const cfg = await configRes.json();
            if (cfg && cfg.enabled && typeof cfg.publicKey === 'string' && cfg.publicKey) {
              nextSub = await self.registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
              });
            }
          }
        }

        if (!nextSub) return;
        const serialized = typeof nextSub.toJSON === 'function' ? nextSub.toJSON() : null;
        if (!serialized || !serialized.endpoint || !serialized.keys) return;

        const clientsList = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        for (const client of clientsList) {
          if (client.url && client.url.startsWith(self.location.origin)) {
            client.postMessage({
              type: 'MK_PUSH_SUBSCRIPTION_CHANGED',
              oldEndpoint,
              subscription: {
                endpoint: serialized.endpoint,
                keys: {
                  p256dh: serialized.keys.p256dh,
                  auth: serialized.keys.auth,
                },
              },
            });
          }
        }
      } catch {
        // Subscription renewal is best-effort; authenticated client re-syncs on next visit.
      }
    })(),
  );
});
