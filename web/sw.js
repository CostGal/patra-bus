// Service worker: offline app shell + OpenFreeMap assets. CACHE is stamped at deploy: do not bump it by hand.
// Never touches /api/ or any other origin except tiles.openfreemap.org (routing, geocoding etc. stay on the network).

const CACHE = 'patra-bus-v18';
const MAP_CACHE = 'patra-bus-map-v1'; // runtime OpenFreeMap cache, bounded (oldest tiles trimmed first)
const MAP_MAX = 4000;
const KEEP_CACHES = [CACHE, MAP_CACHE];

// <pure> (loaded verbatim by tests/offline.test.mjs: no outer references)
// 'static' = immutable per versioned URL (cache-first); 'dynamic' = style + TileJSON (network-first); null = not ours.
function mapKind(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (u.hostname !== 'tiles.openfreemap.org') return null;
  const p = u.pathname;
  if (p.startsWith('/styles/') || p === '/planet' || p === '/planet/') return 'dynamic';
  if (/^\/(planet|fonts|sprites)\/./.test(p)) return 'static';
  return null;
}
// Which cached URLs (oldest first) to delete so at most `max` remain; 10% slack avoids trimming on every put.
// Style/TileJSON entries are never picked: they are few and needed to boot offline.
function trimSelect(urls, max) {
  if (urls.length <= max) return [];
  const drop = urls.length - Math.floor(max * 0.9);
  const out = [];
  for (const u of urls) {
    if (out.length >= drop) break;
    if (mapKind(u) === 'static') out.push(u);
  }
  return out;
}
// </pure>
const NET_TIMEOUT_MS = 4000; // slow connection at a bus stop: fall back to the cached copy instead of hanging

// Must all exist: if one is missing the install fails and the previous version keeps running.
const SHELL = [
  './',
  'vendor/maplibre-gl/maplibre-gl.js',
  'vendor/maplibre-gl/maplibre-gl.css',
  'index.html',
  'app.css',
  'manifest.webmanifest',
  'manifest-dev.webmanifest',
  'icons/dev-icon-180.png',
  'icons/dev-icon-192.png',
  'icons/dev-icon-512.png',
  'icons/dev-maskable-512.png',
  'icon.svg',
  'css/tokens.css',
  'css/arrivals.css',
  'css/trip.css',
  'css/times.css',
  'css/extras.css',
  'css/places.css',
  'css/report.css',
  'css/welcome.css',
  'css/boot.css',
  'css/setup.css',
  'css/glass.css',
  'css/ui-kit.css',
  'css/home.css',
  'css/dev.css',
  'js/app.js',
  'js/ui.js',
  'js/glass.js',
  'js/map.js',
  'js/map-style.js',
  'js/map-stops.js',
  'js/sheet.js',
  'js/motion.js',
  'js/text.js',
  'js/color.js',
  'js/data.js',
  'js/api.js',
  'js/arrivals.js',
  'js/arrivals-view.js',
  'js/demo.js',
  'js/location.js',
  'js/cities.js',
  'js/city-detect.js',
  'js/route.js',
  'js/boot-city.js',
  'js/geo.js',
  'js/walk.js',
  'js/trip.js',
  'js/timetable.js',
  'js/trip-search.js',
  'js/trip-back.js',
  'js/when.js',
  'js/next-bus.js',
  'js/line-times.js',
  'js/times-view.js',
  'js/trip-rescue.js',
  'js/guide.js',
  'js/trip-map.js',
  'js/trip-view.js',
  'js/geocode.js',
  'js/addresses.js',
  'js/fuzzy.js',
  'js/streets.js',
  'js/extra-places.js',
  'js/landmarks.js',
  'js/store.js',
  'js/share.js',
  'js/stop-menu.js',
  'js/bus-view.js',
  'js/settings-view.js',
  'js/install-view.js',
  'js/stats-ask.js',
  'js/privacy-view.js',
  'js/accents.js',
  'js/i18n.js',
  'js/i18n-en.js',
  'js/i18n-en-report.js',
  'js/i18n-en-welcome.js',
  'js/i18n-en-setup.js',
  'js/i18n-en-home.js',
  'js/i18n-en-trip.js',
  'js/i18n-en-times.js',
  'js/i18n-en-install.js',
  'js/i18n-en-dev.js',
  'js/dev-tools.js',
  'js/dev-switch.js',
  'js/i18n-en-privacy.js',
  'js/home-view.js',
  'js/place-icons.js',
  'js/places.js',
  'js/place-view.js',
  'js/platform.js',
  'js/report.js',
  'js/report-view.js',
  'js/welcome.js',
  'js/boot.js',
  'js/start-stop.js',
  'js/setup.js',
  'js/usage.js',
  'js/app-update.js',
  'data/stops.json',
  'data/lines.json',
  // Corfu (docs/MULTI-CITY.md): stops + lines are precached like Patras's, so either city opens offline.
  'data/corfu/stops.json',
  'data/corfu/lines.json',
  // Map letters (TEL-361): Latin, Greek and punctuation, so labels show offline. Rarer ranges are cached when first used.
  'fonts/Manrope%20Regular/0-255.pbf',
  'fonts/Manrope%20Regular/256-511.pbf',
  'fonts/Manrope%20Regular/768-1023.pbf',
  'fonts/Manrope%20Regular/8192-8447.pbf',
  'fonts/Manrope%20Bold/0-255.pbf',
  'fonts/Manrope%20Bold/256-511.pbf',
  'fonts/Manrope%20Bold/768-1023.pbf',
  'fonts/Manrope%20Bold/8192-8447.pbf',
];

// Cached when present; a 404 here must not break the install.
const OPTIONAL = [
  'data/routes.json',
  'data/shapes.json',
  'data/timetable.json',
  'data/corfu/routes.json', // generated per city; a city without them just has no route order / drawn lines
  'data/corfu/shapes.json',
  'fixtures/live-1011.json',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'og-image.png', // link previews only
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: 'reload' bypasses the HTTP cache (Pages serves max-age=600) so a new version never precaches stale files
    const fresh = (u) => new Request(u, { cache: 'reload' });
    await cache.addAll(SHELL.map(fresh));
    await Promise.allSettled(OPTIONAL.map((u) => cache.add(fresh(u))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !KEEP_CACHES.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Extend the worker's lifetime for background work; never let it throw or reject.
function keep(event, promise) {
  try { event.waitUntil(Promise.resolve(promise).catch(() => {})); } catch { /* event already finished */ }
}

async function networkFirst(event) {
  const { request } = event;
  const cache = await caches.open(CACHE);
  // ignoreSearch: the app is opened with ?demo, assets may carry a query
  const cached = () => cache.match(request, { ignoreSearch: true });
  // no-cache = always revalidate (cheap 304), so a stale HTTP-cached file can never overwrite a fresh precache entry.
  // (A navigate request cannot be re-initialised, so the page itself goes through as is.)
  const net = fetch(request, request.mode === 'navigate' ? undefined : { cache: 'no-cache' }).then((res) => {
    if (res.status === 200 && res.type === 'basic') keep(event, cache.put(request, res.clone()));
    return res;
  });
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), NET_TIMEOUT_MS); });
  try {
    const res = await Promise.race([net, timeout]);
    clearTimeout(timer);
    if (res) return res;
    const hit = await cached();
    if (hit) { keep(event, net); return hit; } // keep refreshing the cache in the background
    return await net;
  } catch {
    clearTimeout(timer);
    return (await cached())
      || (request.mode === 'navigate' && (await cache.match('index.html')))
      || Response.error();
  }
}

// ---- OpenFreeMap (the only foreign origin we cache) ----
const mapFirst = async (request) => (await caches.open(MAP_CACHE)).match(request, { ignoreVary: true });
let mapPuts = 0;
async function mapPut(request, res) {
  const cache = await caches.open(MAP_CACHE);
  await cache.put(request, res);
  if (++mapPuts % 50) return;
  const urls = (await cache.keys()).map((r) => r.url);
  await Promise.all(trimSelect(urls, MAP_MAX).map((u) => cache.delete(u)));
}
const cacheable = (res) => res.ok && (res.type === 'cors' || res.type === 'basic');

async function mapStatic(event) {
  const { request } = event;
  const hit = await mapFirst(request);
  if (hit) return hit;
  try {
    const res = await fetch(request);
    if (cacheable(res)) keep(event, mapPut(request, res.clone()));
    return res;
  } catch {
    return Response.error(); // uncached area while offline: MapLibre just leaves it blank
  }
}

async function mapDynamic(event) {
  const { request } = event;
  const net = fetch(request).then((res) => {
    if (cacheable(res)) keep(event, mapPut(request, res.clone()));
    return res;
  });
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), NET_TIMEOUT_MS); });
  try {
    const res = await Promise.race([net, timeout]);
    clearTimeout(timer);
    if (res && res.ok) return res;
    const hit = await mapFirst(request);
    if (hit) { keep(event, net); return hit; }
    return res || await net;
  } catch {
    clearTimeout(timer);
    return (await mapFirst(request)) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.hostname === 'tiles.openfreemap.org') {
    const kind = mapKind(url.href);
    if (kind) event.respondWith(kind === 'static' ? mapStatic(event) : mapDynamic(event));
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  event.respondWith(networkFirst(event));
});

