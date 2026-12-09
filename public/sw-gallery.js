// The browser's own copy of ComfyUI pictures (/api/comfyui/view), so a gallery opens fast.
//
// One browser can be shared by several accounts. A picture is kept here, and served from here,
// only when the server says the copy is the same for everyone: sign-in off (one local user).
// - Kept: only an answer the server marks `public` (never `private`, `no-store` or `no-cache`;
//   no Cache-Control at all is not public either).
// - Served from here: only after the server answers, for this request, that the copy is shared
//   (CACHE_SCOPE_URL). Not known (signed out, an error, no answer) means not shared: the request
//   goes to the server, which decides who sees what.
// - With sign-in on, the copy is emptied at the first picture and nothing more is kept.
// v5 (2026-12-09): v4 and older kept every 200 answer, private ones included, and served them to
// whoever used the browser next. Activating v5 deletes them.
const IMAGE_CACHE = 'gallery-images-v5';
const MAX_CACHED_IMAGES = 200;
const CACHE_SCOPE_URL = '/api/comfyui/view/cache-scope';
const VIEW_PATH = '/api/comfyui/view';

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches
        .keys()
        .then(keys =>
          Promise.all(keys.filter(key => key !== IMAGE_CACHE).map(key => caches.delete(key)))
        ),
    ])
  );
});

async function trimImageCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHED_IMAGES) {
    return;
  }
  const overflow = keys.length - MAX_CACHED_IMAGES;
  await Promise.all(keys.slice(0, overflow).map(key => cache.delete(key)));
}

/** May this answer be kept for whoever uses the browser next? Only one the server marks public. */
function isSharedCacheable(response) {
  if (!response || response.status !== 200) return false;
  const directives = (response.headers.get('cache-control') || '')
    .toLowerCase()
    .split(',')
    .map(part => part.trim().split('=')[0]);
  if (!directives.includes('public')) return false;
  return !directives.some(name => name === 'private' || name === 'no-store' || name === 'no-cache');
}

/**
 * Is the copy shared? Asked of the server for each picture: requests that arrive while one
 * question is out share its answer, and the next request asks again. Anything but
 * `{ "shared": true }` (an error, a refusal, no answer) is no.
 */
let scopeQuestion = null;
function askCacheScope() {
  if (!scopeQuestion) {
    scopeQuestion = fetch(CACHE_SCOPE_URL, { cache: 'no-store', credentials: 'same-origin' })
      .then(response => (response.ok ? response.json() : null))
      .then(body => Boolean(body && body.shared === true))
      .catch(() => false)
      .finally(() => {
        scopeQuestion = null;
      });
  }
  return scopeQuestion;
}

/** Sign-in on, or not known: nothing kept stays. */
function emptyImageCache() {
  return caches.delete(IMAGE_CACHE).catch(() => false);
}

async function answerPicture(request) {
  const shared = await askCacheScope();
  if (!shared) {
    await emptyImageCache();
    return fetch(request);
  }
  const cache = await caches.open(IMAGE_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (isSharedCacheable(response)) {
    // A failed cache write must never fail the picture itself.
    await cache.put(request, response.clone()).catch(() => undefined);
    void trimImageCache(cache);
  }
  return response;
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') {
    return;
  }

  // ComfyUI picture proxy answers only — never HTML/RSC navigations (hijacking navigate/text/html
  // breaks Next soft-refresh and looks like a load loop), nor /api/comfyui/view-metadata or the
  // cache-scope question itself.
  if (url.origin !== self.location.origin || url.pathname !== VIEW_PATH) {
    return;
  }
  // Video and audio stream in byte ranges: a 206 cannot be cached (cache.put throws), which
  // failed the whole response — talking clips showed "no video with supported format". Leave
  // them to the network.
  if (
    event.request.headers.has('range') ||
    /\.(mp4|webm|mov|mkv|wav|mp3|flac|ogg|m4a|aac)$/i.test(url.searchParams.get('filename') || '')
  ) {
    return;
  }

  event.respondWith(answerPicture(event.request));
});
