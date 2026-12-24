// Service worker di SCALPELLO (generato a ogni build da questo modello).
// Pagine: prima la rete, così gli aggiornamenti arrivano subito; la copia salvata serve
// offline. Tutto il resto ha un nome con hash: prima la copia salvata.
const CACHE = 'scalpello-__VERSION__';
const FILES = __FILES__;
const PAGE_TIMEOUT_MS = 3000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('scalpello-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function page(request) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request, { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    if (res.ok) return res;
  } catch { /* offline o rete lenta */ }
  return (await cache.match(request, { ignoreSearch: true, ignoreVary: true })) || cache.match('./', { ignoreVary: true });
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  if (request.mode === 'navigate') {
    e.respondWith(page(request));
    return;
  }
  e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(request, { ignoreVary: true })) || fetch(request)));
});
