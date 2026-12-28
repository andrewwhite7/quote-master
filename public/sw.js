// Offline + instant launch.
// - App pages: try the network for the app shell, but fall back to the cached
//   copy after 1.5s or when offline. Network-first (not cache-first) because a
//   stale shell from an old deploy points at page chunks that no longer exist.
//   The SPA router handles the actual route.
// - JS chunk URLs are re-hashed after Vite injects preload lists
//   (scripts/rebash-chunks.mjs), so cache-first for /_nuxt/* stays valid.
// - A subresource fetch that throws falls back to the cache, or
//   Response.error() when nothing is cached. It must not reject respondWith.
//   404s and text/plain or text/html bodies are never stored.
// The per-deploy build id is appended when the app registers this file, so
// each deploy gets a fresh cache and the browser notices the new worker.
const BUILD = new URL(self.location.href).searchParams.get('v') || 'v3'
importScripts(`/sw-strategy.js?v=${encodeURIComponent(BUILD)}`)
const { beginSubresource, finishSubresource, cachesToDelete } = self.qmSw

const CACHE = `qm-${BUILD}`
const SHELL = '/'
const PRECACHE = '/precache-manifest.json'
// Pages the server answers itself (not the app). Never answer these with the
// cached app: the request has to reach the server.
const SERVER_PAGES = ['/qa-login', '/dev-login']
// "Which build is deployed" files, and the worker scripts themselves: always
// straight from the network, and never answered with the app shell.
const NETWORK_ONLY = ['/version.json', '/precache-manifest.json', '/sw.js', '/sw-strategy.js']

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    let assets = []
    try {
      const r = await fetch(`${PRECACHE}?v=${encodeURIComponent(BUILD)}`, { cache: 'no-store' })
      // A missing file is the SPA HTML shell (200). Parsing that throws, and
      // the catch below would skip the whole precache.
      const type = (r.headers.get('content-type') || '').toLowerCase()
      if (r.ok && type.includes('json')) assets = (await r.json()).assets ?? []
    } catch {
      // Fall back to the shell; runtime caching still fills in visited assets.
    }
    await cache.addAll([...new Set([SHELL, '/manifest.webmanifest', '/icon.svg', ...assets])])
  })())
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(cachesToDelete(keys, CACHE).map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  const url = new URL(req.url)
  // /_nuxt/builds/ holds the "which version is deployed" file: never cache it.
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/_nuxt/builds/')) return

  if (SERVER_PAGES.includes(url.pathname) || NETWORK_ONLY.includes(url.pathname)) return
  // App routes never end in a file extension; a file opened directly goes to the server.
  if (req.mode === 'navigate' && /\.[a-z0-9]+$/i.test(url.pathname)) return
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE)
      // Forward the navigation itself. fetch("/") is a subresource, and Vercel
      // skew protection answers it from the __vdpl deployment, so a reload
      // stayed on the build already open. A document request is not pinned.
      // redirect:'manual' on a navigate request: a redirect is an opaqueredirect (not ok) and falls back to the cached shell.
      const fresh = fetch(req)
        .then((r) => {
          if (r.ok) cache.put(SHELL, r.clone()).catch(() => {})
          return r.ok ? r : null
        })
        .catch(() => null)
      const timeout = new Promise((res) => setTimeout(() => res(null), 1500))
      const first = await Promise.race([fresh, timeout])
      if (first) return first
      const cached = await cache.match(SHELL)
      if (cached) { e.waitUntil(fresh); return cached }
      return (await fresh) || new Response('Offline', { status: 503 })
    })())
    return
  }

  e.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const hit = await cache.match(req)
    if (beginSubresource(!!hit) === 'cache') return hit
    try {
      const r = await fetch(req)
      const plan = finishSubresource({
        ok: r.ok,
        contentType: r.headers.get('content-type'),
        pathname: url.pathname,
        thrown: false,
        hasCache: false,
      })
      if (plan.store) e.waitUntil(cache.put(req, r.clone()).catch(() => {}))
      return r
    } catch {
      const cached = await cache.match(req)
      const plan = finishSubresource({
        ok: false,
        contentType: '',
        pathname: url.pathname,
        thrown: true,
        hasCache: !!cached,
      })
      if (plan.use === 'cache') return cached
      return Response.error()
    }
  })())
})
