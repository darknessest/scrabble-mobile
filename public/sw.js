// Precaching service worker. The swPrecache plugin in vite.config.ts replaces the BUILD line below with the build
// version and every emitted file (paths relative to the scope); the build fails if the line is missing.
const BUILD = { version: 'dev', files: [] };

const CACHE_PREFIX = 'scrabble-';
const CACHE = `${CACHE_PREFIX}${BUILD.version}`;
const scoped = (path) => new URL(path, self.registration.scope).href;
const PRECACHED = new Set(BUILD.files.map(scoped));
const INDEX = scoped('index.html');

self.addEventListener('install', (event) => {
  // No skipWaiting here: an update waits until the page asks for it (SKIP_WAITING). 'no-cache' asks the server about every file, but
  // what the browser holds already (just loaded by the page, or unchanged since the last build) is not downloaded again.
  event.waitUntil(precache());
});

/** A release that lands meanwhile may answer with its own index.html, whose files are not among these: the browser then tries again. */
async function precache() {
  const cache = await caches.open(CACHE);
  await cache.addAll([...PRECACHED].map((url) => new Request(url, { cache: 'no-cache' })));
  const page = await (await cache.match(INDEX)).text();
  const missing = [...page.matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g)].find(([, path]) => !PRECACHED.has(new URL(path, INDEX).href));
  if (!missing) return;
  await caches.delete(CACHE);
  throw new Error(`${missing[1]} belongs to another build`);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Keep the newest previous build: tabs still running it keep loading its lazy chunks (the endgame worker) offline.
      .then((keys) => {
        const old = keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).sort(); // versions sort by build time
        return Promise.all(old.slice(0, -1).map((k) => caches.delete(k)));
      })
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
  // An older build's file (a tab opened before the update): serve it from that build's cache.
  else if (request.url.startsWith(self.registration.scope)) event.respondWith(fromOldBuild(request));
});

/** Looks only in this app's other build caches (the origin's CacheStorage may hold other apps' caches). */
async function fromOldBuild(request) {
  for (const key of await caches.keys()) {
    if (!key.startsWith(CACHE_PREFIX) || key === CACHE) continue;
    const hit = await (await caches.open(key)).match(request, { ignoreSearch: true });
    if (hit) return hit;
  }
  return fetch(request);
}

async function fromCache(key, request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic' && PRECACHED.has(key)) await cache.put(key, response.clone());
  return response;
}
