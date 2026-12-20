// ASSET_VERSION is rewritten by build.js whenever app.js or index.css change,
// so returning visitors always get the new code and old caches are removed.
const ASSET_VERSION = 'efc78477';
const STATIC_CACHE = `atlantic-static-${ASSET_VERSION}`;
const IMAGE_CACHE = 'atlantic-images-v1';
const MAX_CACHED_IMAGES = 150;

const STATIC_ASSETS = [
  './',
  'index.html',
  `index.css?v=${ASSET_VERSION}`,
  `app.js?v=${ASSET_VERSION}`,
  'assets/logo.webp',
  'assets/atlantic.webp',
  'assets/fonts/inter-400-normal.woff2',
  'assets/fonts/playfair-display-700-normal.woff2'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(cache => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key !== STATIC_CACHE && key !== IMAGE_CACHE)
          .map(key => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

async function trimCache(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) {
    await cache.delete(keys[i]);
  }
}

// Network first, cached copy when offline.
async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Only handle this site's own files (analytics and external images go straight to the network).
  if (url.origin !== self.location.origin) return;
  // The CMS must always talk to the network.
  if (url.pathname.includes('/admin/')) return;

  // 1. Pages: network first so new products appear immediately; cached page offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      networkFirst(request, STATIC_CACHE)
        .catch(() => caches.match('index.html'))
    );
    return;
  }

  // 2. Catalog data (products.min.json, catalog-version.json, ...): network first.
  if (url.pathname.endsWith('.json')) {
    event.respondWith(networkFirst(request, STATIC_CACHE));
    return;
  }

  // 3. Product images: cache first (file names never change), capped in size.
  if (url.pathname.includes('/assets/products/')) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(cache =>
        cache.match(request).then(cached => {
          if (cached) return cached;
          return fetch(request).then(response => {
            if (response.ok) {
              cache.put(request, response.clone()).then(() => trimCache(IMAGE_CACHE, MAX_CACHED_IMAGES));
            }
            return response;
          });
        })
      )
    );
    return;
  }

  // 4. Versioned CSS/JS, fonts and other assets: cache first.
  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (response.ok && (url.pathname.includes('/assets/') || url.search.includes('v='))) {
          const clone = response.clone();
          caches.open(STATIC_CACHE).then(cache => cache.put(request, clone));
        }
        return response;
      });
    })
  );
});
