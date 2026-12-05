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
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/';
  }
  return trimmed;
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
