const CACHE_PREFIX = 'study-tracker-app-cache-';
const CACHE = `${CACHE_PREFIX}v80`;
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './private-data.js',
  './materials.js',
  './material-transfer.js',
  './study-planner.js',
  './data.js',
  './curriculum.js',
  './student-guide.js',
  './study-records.js',
  './badge-candidates.js',
  './enrollment-simulation.js',
  './quiz-records.js',
  './app-help.js',
  './calendar-export.js',
  './pwa-update.js',
  './manifest.json',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
  './attendance.js',
  './render-today.js',
  './render-today-timetable.js',
  './render-today-cards.js',
  './render-settings.js',
  './render-schedule.js',
  './render-badges.js',
  './render-progress.js',
  './render-deadlines.js',
  './data-transfer.js',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(APP_SHELL.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;

  if (event.request.mode === 'navigate') {
    // キャッシュ済みの同じ版のHTMLとJSを一緒に使用する。新版はSWのinstallでまとめて取得。
    event.respondWith(caches.open(CACHE).then(async cache =>
      (await cache.match('./index.html')) || networkFirst(event.request, './index.html')));
    return;
  }

  event.respondWith(cacheFirst(event.request));
});

async function networkFirst(request, fallbackUrl) {
  try {
    const response = await fetch(request);
    if (isCacheable(response)) await putInCache(request, response.clone());
    return response;
  } catch (error) {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    const fallback = await cache.match(fallbackUrl);
    if (fallback) return fallback;
    throw error;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (isCacheable(response)) await putInCache(request, response.clone());
  return response;
}

async function putInCache(request, response) {
  try {
    const cache = await caches.open(CACHE);
    await cache.put(request, response);
  } catch (error) {
    // キャッシュ容量不足でも、オンライン取得したレスポンスはそのまま返す。
    console.warn('レスポンスをキャッシュできませんでした。', error);
  }
}

function isCacheable(response) {
  return response && (response.ok || response.type === 'opaque');
}
