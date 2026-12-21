const CACHE_NAME = 'guppycard-pwa-v3';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  const isSameOrigin = url.origin === self.location.origin;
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
        .catch(() => caches.match(e.request))
    );
    return;
  }

  if (isCatalogArchive) {
    // Cache-first для версіонованого cards_web.json.gz?v=...
    e.respondWith(
      caches.match(e.request).then((cached) => {
        if (cached) return cached;
        return fetch(e.request).then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
          }
          return resp;
        });
      })
    );
    return;
  }

  // Stale-while-revalidate для зображень карток (pokemontcg.io, assets.tcgdex.net, іконки)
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
        .catch(() => cached);
      return cached || fetched;
    })
  );
});
