// The build supplies a content hash and the complete hosted app shell.
const prefix = 'noticas-shell-';
const cacheName = prefix + VERSION;
const scope = new URL(self.registration.scope);
const releasePath = new URL('releases/', scope).pathname;
const legacyPath = new URL('src/', scope).pathname;
const assets = SHELL.map(path => new URL(path, scope).href);
const shell = new URL(`releases/${VERSION}/`, scope).href;
const favicon = new URL('favicon.svg', scope).href;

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

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;
  if (request.mode === 'navigate' && (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html')) {
    event.respondWith(navigate(request));
    event.waitUntil(cleanOldCaches().catch(() => {}));
  } else if (url.pathname.startsWith(releasePath) || url.pathname.startsWith(legacyPath)) {
    event.respondWith(caches.match(request).then(response => response || fetch(request)));
  } else if (url.href === favicon) {
    event.respondWith(caches.match(request, { cacheName }).then(response => response || fetch(request)));
  }
});
