/* Keeps Never overstay working offline.
   The page itself comes from the site when it answers quickly, so updates show up at once, else from the cache.
   Everything else comes from the cache. Change CACHE when any file in FILES other than the page changes. */
const PREFIX = 'never-overstay-', CACHE = PREFIX + '1', PAGE = './';
const FILES = [PAGE, 'fonts/schibsted-grotesk.woff2', 'vendor/qrcode.js', 'vendor/jsQR.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
const url = f => new URL(f, registration.scope).href;

self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll(FILES.map(f => new Request(url(f), { cache: 'reload' })));
  await skipWaiting();
})()));

// other tools on this site have caches of their own, so only remove ours
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== CACHE) await caches.delete(k);
  await clients.claim();
})()));

async function page(e) {
  const cache = await caches.open(CACHE);
  const fresh = fetch(url(PAGE), { cache: 'no-cache' }).then(async r => {
    if (!r.ok || r.redirected) throw new Error('not the page');
    await cache.put(url(PAGE), r.clone());
    return r;
  });
  e.waitUntil(fresh.catch(() => {}));
  const saved = await cache.match(url(PAGE));
  if (!saved) return fresh;
  const late = new Promise(ok => setTimeout(ok, 2000, saved));
  return Promise.race([fresh.catch(() => saved), late]);
}

self.addEventListener('fetch', e => {
  const r = e.request, u = r.url.split(/[?#]/)[0];
  if (r.method !== 'GET') return;
  if (r.mode === 'navigate') { if (u === url(PAGE) || u === url('index.html')) e.respondWith(page(e)); return; }
  if (FILES.some(f => url(f) === u)) e.respondWith(caches.open(CACHE).then(c => c.match(u)).then(s => s || fetch(r)));
});
