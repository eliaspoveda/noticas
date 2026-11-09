// The build supplies a content hash and the complete hosted app shell.
const prefix = 'noticas-shell-';
const cacheName = prefix + VERSION;
const scope = new URL(self.registration.scope);
const assets = new Set(SHELL.map(path => new URL(path, scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    [...assets].map(url => new Request(url, { cache: 'reload' }))
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const shellNavigation = request.mode === 'navigate' && url.origin === scope.origin
    && (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html');
  if (shellNavigation || assets.has(request.url)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      return await cache.match(shellNavigation ? scope.href : request) || fetch(request);
    })());
  }
});
