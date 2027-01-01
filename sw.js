/* Offline support for the website: fresh files when online, cached ones when not. */
const CACHE = 're-photoroom-v32';
const SHELL = [
  './', './batch.html', './studio.html', './styles.css', './studio.css', './tool.css', './manifest.webmanifest', './icons/icon-192.png', './icons/tiles-before.webp', './icons/tiles-products.webp', './models/ort.wasm.bundle.min.js', './models/ort.webgpu.bundle.min.js',
  ...['ai', 'app', 'backdrops', 'batches', 'db', 'draw', 'enhance-photos', 'export', 'fix-cutout', 'glass', 'handoff', 'host', 'imageproc', 'layers', 'light', 'look', 'look-controls', 'matte', 'matte-models', 'matte-worker', 'menu', 'merge', 'model-loader', 'platform', 'render-item', 'rubber', 'sizes', 'store', 'util', 'zip'].map((n) => `./js/${n}.js`),
  ...['ai-service', 'ai-worker', 'db', 'editor', 'enhance', 'enhance-worker', 'fx', 'in-batch', 'inpaint-worker', 'main', 'model', 'panels', 'picker', 'picker-worker', 'render', 'tools', 'ui', 'video'].map((n) => `./js/studio/${n}.js`),
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
const keyOf = (request) => {
  if (request.mode !== 'navigate') return request;
  const page = new URL(request.url).pathname.split('/').pop();
  return ['batch.html', 'studio.html'].includes(page) ? `./${page}` : './';
};

/** Adds the headers that let the models use several processor threads. GitHub Pages cannot send them. */
const isolated = (res) => {
  if (!res.ok) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  if (/\/models\/.*\.(wasm|onnx[.\d]*)$/.test(request.url)) return; // model-loader.js keeps these itself
  e.respondWith(
    // Asks the server whether the browser's own copy is still current, so a new page never gets old scripts.
    fetch(request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(keyOf(request), copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(keyOf(request))) || Response.error())
      .then(isolated),
  );
});
