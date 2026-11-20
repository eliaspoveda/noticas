// The build supplies a content hash and the complete hosted app shell.
const prefix = 'noticas-shell-';
const cacheName = prefix + VERSION;
const scope = new URL(self.registration.scope);
const releasePath = new URL('releases/', scope).pathname;
const releasePage = /^releases\/[a-f0-9]{24}(?:\/(?:index\.html)?)?$/;
const assets = SHELL.map(path => new URL(path, scope).href);
const shell = new URL(`releases/${VERSION}/`, scope).href;
const staticAssets = new Set(assets.filter(url => !new URL(url).pathname.startsWith(releasePath)));
const shareTarget = new URL('share-target', scope);
const shareCacheName = 'noticas-shares';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    assets.map(url => new Request(url, { cache: 'reload', redirect: 'error' }))
  )).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

async function cleanOldCaches() {
  // Open tabs may still need to import files from an earlier release.
  if ((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length) return;
  const names = await caches.keys();
  const current = names.indexOf(cacheName);
  if (current < 0) return;
  // A newer worker may already be preparing its cache.
  await Promise.all(names.slice(0, current).filter(name => name.startsWith(prefix))
    .map(name => caches.delete(name)));
}

async function navigate(request) {
  const response = await fetch(request, { cache: 'no-cache', signal: AbortSignal.timeout(4000) })
    .catch(() => null);
  if (response?.ok || response?.type === 'opaqueredirect') return response;
  return await caches.match(shell, { cacheName }) || response || Response.error();
}

async function cleanExpiredShares() {
  if (!await caches.has(shareCacheName)) return;
  const cache = await caches.open(shareCacheName);
  await Promise.all((await cache.keys()).map(async key => {
    const response = await cache.match(key);
    if (response && Date.parse(response.headers.get('Expires')) <= Date.now()) await cache.delete(key);
  }));
}

function shareError(kind) {
  return new Response(SHARE_ERRORS[kind], {
    status: 400,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

async function acceptShare(request) {
  try {
    const fields = await request.formData();
    const parts = ['title', 'text', 'url'].map(name => fields.get(name))
      .filter(value => typeof value === 'string').map(value => value.trim().slice(0, 10301)).filter(Boolean);
    const text = [...new Set(parts)].join('\n').slice(0, 10301);
    if (!text) return shareError('emptyShare');

    const id = crypto.randomUUID();
    const cache = await caches.open(shareCacheName);
    await cache.put(`${shareTarget.href}/${id}`, new Response(text, {
      headers: { Expires: new Date(Date.now() + 60 * 60 * 1000).toUTCString() },
    }));
    return Response.redirect(new URL(`#share=${id}`, scope).href, 303);
  } catch {
    return shareError('failedShare');
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode === 'navigate' && request.method === 'POST' && request.url === shareTarget.href) {
    event.respondWith(acceptShare(request));
    event.waitUntil(cleanExpiredShares().catch(() => {}));
    return;
  }
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;
  const page = url.pathname.slice(scope.pathname.length);
  if (request.mode === 'navigate' && (page === '' || page === 'index.html' || releasePage.test(page))) {
    event.respondWith(navigate(request));
    event.waitUntil(cleanOldCaches().catch(() => {}));
    event.waitUntil(cleanExpiredShares().catch(() => {}));
  } else if (url.pathname.startsWith(releasePath)) {
    event.respondWith(caches.match(request).then(response => response || fetch(request)));
  } else if (staticAssets.has(url.href)) {
    event.respondWith(caches.match(request, { cacheName }).then(response => response || fetch(request)));
  }
});

// Reminder notifications open Noticas, reusing an open tab when there is one.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const open = windows.find(client => client.url.startsWith(scope.href));
    return open ? open.focus() : self.clients.openWindow(scope.href);
  }));
});
