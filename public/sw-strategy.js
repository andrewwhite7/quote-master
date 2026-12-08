// Pure decisions for public/sw.js. Loaded with importScripts so unit tests and
// the worker run the same file. No fetch and no Cache API here.
// Wrapped so the function names are not worker globals: a service worker is
// strict, and `const { beginSubresource }` in sw.js would clash with them.
self.qmSw = (function () {
function isCacheableSubresource(pathname, ok, contentType) {
  if (!ok) return false
  const type = String(contentType || '').toLowerCase()
  const hashed = pathname.startsWith('/_nuxt/') && /\.(?:js|css)$/.test(pathname)
  // A missing hashed file is a 404 text/plain (or an HTML fallback). Storing
  // that would make every later load reuse the error.
  if (hashed && (type.includes('text/plain') || type.includes('text/html'))) return false
  if (pathname.startsWith('/_nuxt/')) return true
  return /\.(?:svg|png|webmanifest)$/.test(pathname)
}

// Cache-first. A hit never touches the network, so a failed fetch only
// happens when this URL was not stored. `hasCache` covers a race where the
// cache gained the response after the first lookup.
function beginSubresource(hasHit) {
  return hasHit ? 'cache' : 'network'
}

function finishSubresource({ ok, contentType, pathname, thrown, hasCache }) {
  if (thrown) return { store: false, use: hasCache ? 'cache' : 'error' }
  return { store: isCacheableSubresource(pathname, ok, contentType), use: 'network' }
}

function cachesToDelete(keys, current) {
  return keys.filter((key) => key !== current)
}

return { isCacheableSubresource, beginSubresource, finishSubresource, cachesToDelete }
})()
