// Service worker: aplikace se otevře i bez signálu (data z tabulky ale potřebují síť).
// Nová verze se projeví do ~10 minut po nasazení (tak dlouho drží GitHub Pages soubory
// v HTTP cache prohlížeče). VERSION zvyš při změně tohoto souboru nebo seznamu SHELL.
const VERSION = 'vladybufet-v9';
const SHELL = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/api.js',
  'js/logic.js',
  'js/payment.js',
  'js/qr.js',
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
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => {}))))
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

// Soubory aplikace: nejdřív síť (přes HTTP cache prohlížeče), bez sítě cache service workeru.
// Požadavky na backend (jiná doména) service worker neřeší.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // Jen soubory aplikace – nikdy odpovědi backendu (mají query parametry s tokenem).
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search) return;
  event.respondWith(
    fetch(request)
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
