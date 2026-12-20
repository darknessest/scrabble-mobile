// Precaching service worker. The swPrecache plugin in vite.config.ts replaces the BUILD line below with the build
// version and every emitted file (paths relative to the scope); the build fails if the line is missing.
const BUILD = { version: 'dev', files: [] };

const CACHE_PREFIX = 'scrabble-';
const CACHE = `${CACHE_PREFIX}${BUILD.version}`;
const scoped = (path) => new URL(path, self.registration.scope).href;
const PRECACHED = new Set(BUILD.files.map(scoped));
const INDEX = scoped('index.html');

self.addEventListener('install', (event) => {
  // No skipWaiting here: an update waits until the page asks for it (SKIP_WAITING).
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll([...PRECACHED].map((url) => new Request(url, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    // Every navigation inside the scope is the app shell (join links only differ in the query string).
    event.respondWith(fromCache(INDEX, request));
    return;
  }
  const url = new URL(request.url);
  if (PRECACHED.has(url.origin + url.pathname)) event.respondWith(fromCache(url.origin + url.pathname, request));
});

async function fromCache(key, request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic' && PRECACHED.has(key)) await cache.put(key, response.clone());
  return response;
}
