/* Offline support for the website: fresh files when online, cached ones when not. */
const CACHE = 're-photoroom-v1';
const SHELL = [
  './', './styles.css', './manifest.webmanifest', './icons/icon-192.png',
  ...['ai', 'app', 'db', 'demo', 'imageproc', 'platform', 'store', 'util', 'zip'].map((n) => `./js/${n}.js`),
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  // Only this app's caches: other sites can share the same github.io origin.
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('re-photoroom-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          // Pages differ only by ?projectId=, so store them under one key.
          e.waitUntil(caches.open(CACHE).then((c) => c.put(request.mode === 'navigate' ? './' : request, copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(request.mode === 'navigate' ? './' : request)) || Response.error()),
  );
});
