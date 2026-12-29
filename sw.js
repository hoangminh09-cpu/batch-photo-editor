/* Offline support for the website: fresh files when online, cached ones when not. */
const CACHE = 're-photoroom-v7';
const SHELL = [
  './', './studio.html', './styles.css', './studio.css', './tool.css', './manifest.webmanifest', './icons/icon-192.png', './icons/contact-sheet.webp', './models/ort.wasm.bundle.min.js',
  ...['latin', 'latin-ext', 'vietnamese'].map((n) => `./fonts/archivo-${n}.woff2`),
  ...['ai', 'app', 'db', 'demo', 'fix-cutout', 'imageproc', 'matte', 'matte-models', 'matte-worker', 'merge', 'model-loader', 'platform', 'store', 'util', 'zip'].map((n) => `./js/${n}.js`),
  ...['ai-service', 'ai-worker', 'db', 'editor', 'enhance', 'enhance-worker', 'fx', 'inpaint-worker', 'main', 'model', 'panels', 'picker', 'picker-worker', 'render', 'tools', 'ui', 'video'].map((n) => `./js/studio/${n}.js`),
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  // Only this app's caches: other sites can share the same github.io origin.
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('re-photoroom-') && k !== CACHE && !k.startsWith('re-photoroom-models-')).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Pages differ only by their query, so each is stored under one key. */
const keyOf = (request) => (request.mode !== 'navigate' ? request : new URL(request.url).pathname.endsWith('/studio.html') ? './studio.html' : './');

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  if (/\/models\/.*\.(wasm|onnx[.\d]*)$/.test(request.url)) return; // model-loader.js keeps these itself
  e.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(keyOf(request), copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(keyOf(request))) || Response.error()),
  );
});
