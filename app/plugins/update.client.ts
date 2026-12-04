// Detects a new deploy and offers a one-tap update.
//
// iOS keeps home-screen apps suspended in memory, so a new version only loads
// after a real restart. Every time the app comes back on screen (and on launch)
// we compare this build's id with the deployed one in /version.json.
//
// check() answers 'ready' (a newer build is deployed), 'current', or
// 'unknown' (the server couldn't be reached or answered oddly). 'unknown' must
// never be shown as "latest": a phone stuck on an old build would never know.
// applyUpdate() is the only way to move to the new build: a plain reload can
// be answered by the offline cache with the old app shell.
export type UpdateCheck = 'ready' | 'current' | 'unknown'

export default defineNuxtPlugin(() => {
  const current = useRuntimeConfig().public.appVersion
  const updateReady = useState('updateReady', () => false)
  let last = 0

  async function check(force = false): Promise<UpdateCheck> {
    if (import.meta.dev) return 'current'
    if (!force && Date.now() - last < 30_000) return updateReady.value ? 'ready' : 'current'
    last = Date.now()
    try {
      // A unique URL so no cache along the way (service worker, browser, CDN) can answer.
      const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
      const id = r.ok ? (await r.json() as { id?: unknown })?.id : undefined
      if (typeof id !== 'string' || !id) return updateReady.value ? 'ready' : 'unknown'
      if (id !== current) updateReady.value = true
      return updateReady.value ? 'ready' : 'current'
    } catch {
      return updateReady.value ? 'ready' : 'unknown'
    }
  }

  async function applyUpdate() {
    // Let the service worker pick up any change to itself, drop the old app
    // shell (which would keep showing the previous build), then reload.
    try {
      const reg = await navigator.serviceWorker?.getRegistration()
      await reg?.update().catch(() => {})
      if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k)
    } catch { /* reload anyway */ }
    location.reload()
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
  addEventListener('online', () => check())
  setTimeout(() => check(), 3000)

  return { provide: { checkForUpdate: check, applyUpdate } }
})
