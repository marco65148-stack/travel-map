/* 離線外殼快取。更新網站檔案時請把版本號 +1。
   只快取本站檔案；OSM 圖磚、Nominatim、Google 地圖等外部請求一律不經手。
   使用者資料存在 localStorage，與此快取無關，更換版本不會影響。 */
const CACHE = 'travel-map-v18c';
const SHELL = [
  './',
  'index.html',
  'app.js',
  'style.css',
  'leaflet.js',
  'leaflet.css',
  'leaflet.markercluster.js',
  'MarkerCluster.css',
  'manifest.webmanifest',
  'icon.svg',
  'data/places.json',
  'data/fuel.json',
  'data/pois.json',
  'data/stores.json',
  'data/supply.json',
  'routes/index.json',
  'routes/demo.json',
  'routes/taiwan-ring-2026-12.json',
  'routes/taiwan-3-romantic-d1.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('travel-map-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function putCache(req, res) {
  if (res && res.ok && res.type === 'basic') {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}

// 網路優先（HTML、JSON 資料），離線時退回快取
function networkFirst(req, fallbackUrl) {
  return fetch(req)
    .then((res) => putCache(req, res))
    .catch(() => caches.match(req, { ignoreSearch: true })
      .then((hit) => hit || (fallbackUrl ? caches.match(fallbackUrl) : undefined))
      .then((hit) => hit || new Response('離線中，且尚未快取此檔案。', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })));
}

// 先回快取、背景更新（JS／CSS／圖片）
function staleWhileRevalidate(req) {
  return caches.match(req).then((hit) => {
    const net = fetch(req).then((res) => putCache(req, res)).catch(() => hit);
    return hit || net;
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, 'index.html'));
  } else if (url.pathname.endsWith('.json') || url.pathname.endsWith('.webmanifest')) {
    event.respondWith(networkFirst(req));
  } else {
    event.respondWith(staleWhileRevalidate(req));
  }
});
