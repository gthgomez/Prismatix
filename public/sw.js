// Prismatix service worker: network-first shell, validated asset caching, and
// a non-disruptive migration from the original v1 cache.

const CACHE_NAME = 'prismatix-shell-v2';
const CACHE_PREFIX = 'prismatix-shell-';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/prismatix-icon-draft.svg',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const existingCaches = await caches.keys();

    // Only remove caches owned by Prismatix; unrelated origin caches belong to
    // other apps on the same host and must not be touched.
    await Promise.all(existingCaches
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));

    await self.clients.claim();
    // Claim old clients without reloading them: a worker cannot distinguish a
    // failed startup from a healthy tab with unsent work. A user-initiated
    // navigation is network-first and loads the current shell.
  })());
});

function isPrismatixRequest(url) {
  return url.origin === self.location.origin;
}

function isScriptPath(pathname) {
  return /\.(?:m?js)$/i.test(pathname);
}

function isStylePath(pathname) {
  return /\.css$/i.test(pathname);
}

function hasExpectedContentType(response, pathname) {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('text/html')) return false;
  if (isScriptPath(pathname)) return /(?:javascript|ecmascript)/.test(contentType);
  if (isStylePath(pathname)) return contentType.includes('text/css');
  return true;
}

function unavailableAsset() {
  return new Response('Prismatix asset is unavailable.', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function cacheBestEffort(cache, request, response) {
  try {
    await cache.put(request, response);
  } catch {
    // A cache quota or storage failure must not replace a successful response.
  }
}

async function handleNavigation(request, cache) {
  try {
    const response = await fetch(request);
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (response.ok && contentType.includes('text/html')) {
      await cacheBestEffort(cache, request, response.clone());
      const url = new URL(request.url);
      if (url.pathname === '/') await cacheBestEffort(cache, '/index.html', response.clone());
      return response;
    }
    return response;
  } catch {
    const shell = await cache.match('/index.html');
    if (shell && shell.headers.get('content-type')?.toLowerCase().includes('text/html')) return shell;
    return new Response('Prismatix is unavailable offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}

async function handleAsset(request, cache, url) {
  const cached = await cache.match(request);
  if (cached && !hasExpectedContentType(cached, url.pathname)) {
    // Remove a corrupt v1 entry (not the whole cache) before trying the network.
    await cache.delete(request);
  } else if (cached) {
    try {
      const response = await fetch(request);
      if (response.ok && hasExpectedContentType(response, url.pathname)) {
        await cacheBestEffort(cache, request, response.clone());
        return response;
      }
      return response.status === 200 ? unavailableAsset() : response;
    } catch {
      return cached;
    }
  }

  try {
    const response = await fetch(request);
    if (response.ok && hasExpectedContentType(response, url.pathname)) {
      await cacheBestEffort(cache, request, response.clone());
      return response;
    }
    return response.status === 200 ? unavailableAsset() : response;
  } catch {
    return unavailableAsset();
  }
}

async function handleStatic(request, cache) {
  try {
    const response = await fetch(request);
    if (response.ok && !response.headers.get('content-type')?.toLowerCase().includes('text/html')) {
      await cacheBestEffort(cache, request, response.clone());
      return response;
    }
    return response.status === 200 && response.headers.get('content-type')?.toLowerCase().includes('text/html')
      ? unavailableAsset()
      : response;
  } catch {
    const cached = await cache.match(request);
    if (cached && !cached.headers.get('content-type')?.toLowerCase().includes('text/html')) return cached;
    return new Response('Prismatix resource is unavailable offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Keep all auth, API, database, provider, and non-GET traffic network-only.
  if (
    // Existing localhost registrations may still be active after a dev
    // server restart. Only Vite knows how to serve transformed source files.
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname.startsWith('/@vite/') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/rest/') ||
    url.pathname.startsWith('/auth/') ||
    url.pathname.startsWith('/functions/') ||
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('openrouter.ai') ||
    url.hostname.includes('api.openai.com') ||
    url.hostname.includes('api.search.brave.com') ||
    event.request.method !== 'GET' ||
    !isPrismatixRequest(url)
  ) return;

  event.respondWith(caches.open(CACHE_NAME).then((cache) => {
    if (event.request.mode === 'navigate') return handleNavigation(event.request, cache);
    if (url.pathname.startsWith('/assets/') || event.request.destination === 'script' || event.request.destination === 'style') {
      return handleAsset(event.request, cache, url);
    }
    return handleStatic(event.request, cache);
  }));
});
