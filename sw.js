const CACHE_NAME = 'live-en-zh-shell-v4';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './audio-worklet.js',
  './js/config.js',
  './js/api-key.js',
  './js/audio-utils.js',
  './js/audio-engine.js',
  './js/gemini-live.js',
  './js/history.js',
  './js/ui-helpers.js',
  './js/app.js',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          APP_SHELL_ASSETS.map((assetUrl) =>
            // Bypass GitHub Pages' 10-minute HTTP max-age cache during SW install.
            fetch(new Request(assetUrl, { cache: 'reload' })).then((response) => {
              if (!response.ok) {
                throw new Error(`Failed to precache ${assetUrl}: ${response.status}`);
              }
              return cache.put(assetUrl, response);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never intercept or cache external APIs (e.g. generativelanguage.googleapis.com).
  if (url.origin !== self.location.origin) {
    return;
  }

  // Navigation requests: network-first (revalidating HTTP cache) with offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(new Request(request, { cache: 'no-cache' }))
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Same-origin static assets: network-first (ETag revalidation) so fixes apply immediately,
  // falling back to cached app shell when offline.
  event.respondWith(
    fetch(new Request(request, { cache: 'no-cache' }))
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }))
  );
});
