// The production build replaces this declaration with an integrity-pinned manifest.
const shell = null;
const cacheName = 'squirrel-shell-' + shell.version;
const paths = new Set(shell.assets.map(asset => asset.path));

self.addEventListener('install', event => {
  // Keep the previous worker active until its open tabs close. A failed
  // download must never replace a complete shell with a partial release.
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    shell.assets.map(({ path, integrity }) => new Request(path, {
      integrity, cache: 'reload', credentials: 'omit', redirect: 'error',
    })),
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('squirrel-shell-') && key !== cacheName)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const path = request.mode === 'navigate' && ['/', '/scanner', '/scanner/'].includes(url.pathname)
    ? '/index.html' : url.pathname;
  if (!paths.has(path) || (url.search && request.mode !== 'navigate')) return;
  event.respondWith(caches.open(cacheName).then(cache => cache.match(path))
    .then(cached => cached ?? fetch(request)));
});
