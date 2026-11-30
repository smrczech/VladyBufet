// Service worker: aplikace se otevře i bez signálu (data z tabulky ale potřebují síť).
// Soubory aplikace se při každém otevření ověří na serveru, takže nová verze se projeví
// hned po nasazení. VERSION stačí zvýšit při změně tohoto souboru nebo seznamu SHELL.
const VERSION = 'vladybufet-v7';
const SHELL = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/api.js',
  'js/logic.js',
  'js/config.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      // config.js nemusí existovat – chybějící soubor instalaci nezastaví
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(fresh(url)).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/**
 * Požadavek, který obejde HTTP cache prohlížeče (GitHub Pages ji nastavuje na 10 min):
 * server odpoví 304 „beze změny“, nebo pošle novou verzi. Navigační požadavek nejde
 * zkopírovat s jinými volbami (TypeError), proto se staví znovu z URL.
 */
function fresh(url) {
  return new Request(url, { cache: 'no-cache', credentials: 'same-origin' });
}

// Soubory aplikace: nejdřív síť (aby se aktualizace projevily hned), bez sítě cache.
// Požadavky na backend (jiná doména) service worker neřeší.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // Jen soubory aplikace – nikdy odpovědi backendu (mají query parametry s tokenem).
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search) return;
  event.respondWith(
    fetch(fresh(request.url))
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true })
        .then((cached) => cached || caches.match('index.html'))),
  );
});
