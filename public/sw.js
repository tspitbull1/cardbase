const CACHE_NAME = 'guppycard-pwa-v6';
const IMG_CACHE_NAME = 'guppycard-images-v1';
const MAX_IMG_CACHE_ENTRIES = 120;

const trimImageCache = async () => {
  try {
    const cache = await caches.open(IMG_CACHE_NAME);
    const keys = await cache.keys();
    if (keys.length > MAX_IMG_CACHE_ENTRIES) {
      const excess = keys.length - MAX_IMG_CACHE_ENTRIES;
      await Promise.all(keys.slice(0, excess).map((req) => cache.delete(req)));
    }
  } catch {
    // ignore quota/cleanup errors
  }
};

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  const allowed = new Set([CACHE_NAME, IMG_CACHE_NAME]);
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !allowed.has(k)).map((k) => caches.delete(k)))
    ).then(() => clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  const isSameOrigin = url.origin === self.location.origin;
  const isCardImageCdn =
    url.hostname === 'images.pokemontcg.io' || url.hostname === 'assets.tcgdex.net';

  if (!isSameOrigin && !isCardImageCdn) {
    return;
  }

  const isCatalogArchive =
    isSameOrigin &&
    (url.pathname.endsWith('cards_web.json.gz') || url.pathname.endsWith('cards_web.json'));

  const isNavigationOrAppShell =
    e.request.mode === 'navigate' ||
    (isSameOrigin && /\.(html|js|css|json)$/i.test(url.pathname) && !isCatalogArchive);

  if (isNavigationOrAppShell) {
    // Network-first для оболонки застосунку, щоб оновлення на GitHub Pages застосовувались одразу
    e.respondWith(
      fetch(e.request)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
          }
          return resp;
        })
        .catch(() => caches.match(e.request).then((cached) => cached || new Response('', { status: 503 })))
    );
    return;
  }

  if (isCatalogArchive) {
    // Cache-first для версіонованого cards_web.json.gz?v=...
    e.respondWith(
      caches.match(e.request).then((cached) => {
        if (cached) return cached;
        return fetch(e.request)
          .then((resp) => {
            if (resp && resp.status === 200) {
              const clone = resp.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
            }
            return resp;
          })
          .catch(() => new Response('', { status: 503 }));
      })
    );
    return;
  }

  if (isCardImageCdn) {
    // Cache-first із лімітом 120 зображень (щоб не роздувати сховище та миттєво віддавати вже бачені картки)
    e.respondWith(
      caches.open(IMG_CACHE_NAME).then((cache) =>
        cache.match(e.request).then((cached) => {
          if (cached) return cached;
          return fetch(e.request)
            .then((resp) => {
              if (resp && resp.status === 200) {
                const clone = resp.clone();
                cache.put(e.request, clone).then(trimImageCache);
              }
              return resp;
            })
            .catch(() => new Response('', { status: 503 }));
        })
      )
    );
    return;
  }

  // Stale-while-revalidate для локальних іконок та інших асетів
  e.respondWith(
    caches.match(e.request).then((cached) => {
      const fetched = fetch(e.request)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
          }
          return resp;
        })
        .catch(() => cached || new Response('', { status: 503 }));
      return cached || fetched;
    })
  );
});
