/* Heximes Mail — hizmet çalışanı (service worker)
 *
 * Yalnız uygulama kabuğunu önbelleğe alır: HTML, betikler, stiller, yazı tipleri ve simgeler.
 * /api/ altındaki hiçbir yanıt (posta, ek, oturum) önbelleğe alınmaz; posta içeriği cihazda saklanmaz.
 */
const VERSION = 'v1';
const SHELL_CACHE = `hm-shell-${VERSION}`;
const ASSET_CACHE = `hm-assets-${VERSION}`;
const SHELL_URLS = [
  '/',
  '/index.html',
  '/theme-init.js',
  '/manifest.webmanifest',
  '/logo.png',
  '/favicon.png',
  '/icon-192.png',
  '/icon-512.png',
];

/** index.html'in yüklediği derleme çıktılarını (/assets/...) bulup önbelleğe alır. */
async function precacheBuildAssets() {
  const res = await fetch('/index.html', { cache: 'no-cache' });
  if (!res.ok) return;
  const html = await res.text();
  const urls = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
  if (urls.length > 0) await (await caches.open(ASSET_CACHE)).addAll(urls);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => precacheBuildAssets())
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('hm-') && k !== SHELL_CACHE && k !== ASSET_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isCacheable(response) {
  return response && response.ok && response.type === 'basic';
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API, canlı olaylar ve medya vekili her zaman ağdan gelir.
  if (url.pathname.startsWith('/api/')) return;

  // Sayfa gezintisi: önce ağ; çevrimdışıysa önbellekteki uygulama kabuğu.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (isCacheable(res)) {
            const copy = res.clone();
            void caches.open(SHELL_CACHE).then((c) => c.put('/index.html', copy));
          }
          return res;
        })
        .catch(async () => (await caches.match('/index.html', { ignoreVary: true })) || Response.error()),
    );
    return;
  }

  // Hash'li derleme çıktıları değişmez: önce önbellek.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req, { ignoreVary: true }).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (isCacheable(res)) {
              const copy = res.clone();
              void caches.open(ASSET_CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Diğer statik dosyalar: önbellekten hemen ver, arka planda tazele.
  event.respondWith(
    caches.match(req, { ignoreVary: true }).then((hit) => {
      const network = fetch(req)
        .then((res) => {
          if (isCacheable(res)) {
            const copy = res.clone();
            void caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => hit || Response.error());
      return hit || network;
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') void self.skipWaiting();
});
