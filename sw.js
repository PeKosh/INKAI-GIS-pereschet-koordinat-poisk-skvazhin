// Телефон, работа без интернета: все файлы приложения сохраняются при первом открытии.
// VERSION меняет команда «npm run version»; без неё телефоны не увидят обновление.
const VERSION = '32bbd77b709c';
const FILES = [
  './',
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'inkai.png',
  'wn.png',
  'wordmark.png',
  'readme.pdf',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-mask-512.png',
  'js/app.js',
  'js/base.js',
  'js/calc.js',
  'js/export.js',
  'js/gps.js',
  'js/scheme.js',
  'js/storage.js',
  'js/wells.js',
  'js/xlsx-read.js',
  'js/zip.js',
];
const CACHE = `скважины-${VERSION}`;

self.addEventListener('install', (event) => {
  const requests = FILES.map((file) => new Request(file, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith('скважины-') && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  event.respondWith(
    caches.open(CACHE)
      .then((cache) => cache.match(request, { ignoreSearch: true }))
      .then((cached) => cached ?? fetch(request)),
  );
});
