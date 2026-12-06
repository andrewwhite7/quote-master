// Offline + instant launch.
// - App pages: try the network for the app shell, but fall back to the cached
//   copy after 1.5s or when offline. Network-first (not cache-first) because a
//   stale shell from an old deploy points at page chunks that no longer exist.
//   The SPA router handles the actual route.
// - /_nuxt/* files are content-hashed, so cache-first is always correct.
// - The built app is pre-cached at install so every route works offline.
//   The per-deploy build id is appended when the app registers this file, so
//   each deploy gets a fresh cache and the browser notices the new worker.
const BUILD = new URL(self.location.href).searchParams.get('v') || 'v3'
const CACHE = `qm-${BUILD}`
const SHELL = '/'
const PRECACHE = '/precache-manifest.json'
// Pages the server answers itself (not the app). Never answer these with the
// cached app: the request has to reach the server.
const SERVER_PAGES = ['/qa-login', '/dev-login']
// "Which build is deployed" files: always straight from the network, and never
// answered with the app shell (that showed the app's 404 page instead).
const NETWORK_ONLY = ['/version.json', '/precache-manifest.json']

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    let assets = []
    try {
      const r = await fetch(`${PRECACHE}?v=${encodeURIComponent(BUILD)}`, { cache: 'no-store' })
      if (r.ok) assets = (await r.json()).assets ?? []
    } catch {
      // Fall back to the shell; runtime caching still fills in visited assets.
    }
    await cache.addAll([...new Set([SHELL, '/manifest.webmanifest', '/icon.svg', ...assets])])
  })())
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k)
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
    if (hit) return hit
    const r = await fetch(req)
    if (r.ok && (url.pathname.startsWith('/_nuxt/') || /\.(svg|png|webmanifest)$/.test(url.pathname))) cache.put(req, r.clone())
    return r
  })())
})
