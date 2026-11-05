/* Campus Ticket Watch service worker: offline app shell + Firebase Cloud Messaging.
 * The Firebase web config is passed in the registration URL (?config=...), because
 * service workers can't read Vite's env variables. Those values are public. */

const FIREBASE_VERSION = '13.2.0'; // keep in sync with package.json
const CACHE = 'ctw-shell-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/badge-96.png', '/icons/favicon-32.png'];
const isDev = ['localhost', '127.0.0.1'].includes(self.location.hostname);

// ---------------- Push (FCM) ----------------
const rawConfig = new URL(self.location.href).searchParams.get('config');
if (rawConfig) {
  importScripts(
    `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app-compat.js`,
    `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-messaging-compat.js`,
  );
  firebase.initializeApp(JSON.parse(rawConfig));
  const messaging = firebase.messaging();

  // The push server sends data-only messages so we control how they look.
  messaging.onBackgroundMessage((payload) => {
    if (payload.notification) return; // FCM already displayed it
    const d = payload.data || {};
    return self.registration.showNotification(d.title || 'Campus Ticket Watch', {
      body: d.body || 'New report near you',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: d.reportId || undefined,
      renotify: Boolean(d.reportId),
      data: { url: d.url || '/' },
    });
  });
}

self.addEventListener('notificationclick', (event) => {
  if (event.notification.data?.FCM_MSG) return; // handled by the FCM SDK
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin) {
          await w.focus();
          return w.navigate(url);
        }
      }
      return clients.openWindow(url);
    })(),
  );
});

// ---------------- Offline app shell ----------------
async function cacheShell() {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL);
  // Also cache the hashed JS/CSS that index.html references.
  const html = await (await cache.match('/')).text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await cache.addAll(assets);
}

self.addEventListener('install', (event) => {
  event.waitUntil(isDev ? Promise.resolve() : cacheShell().catch((err) => console.warn('precache failed', err)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (isDev || req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/__/')) return; // Firebase, tiles, auth

  // Pages: network first, fall back to the cached shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          const cache = await caches.open(CACHE);
          cache.put('/', res.clone());
          return res;
        } catch {
          return (await caches.match('/')) || Response.error();
        }
      })(),
    );
    return;
  }

  // Hashed build assets never change: cache first. Icons etc.: stale-while-revalidate.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => cached || Response.error());
      if (cached && url.pathname.startsWith('/assets/')) return cached;
      return cached || network;
    })(),
  );
});
