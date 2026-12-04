import { ref } from 'vue'

// Detects a new deploy and offers a one-tap update.
//
// iOS keeps home-screen apps suspended in memory, so a new version only loads
// after a real restart. Every time the app comes back on screen (and on launch)
// we compare this build's id with the deployed one (server/api/version.get.ts).
//
// check() answers 'ready' (a newer build is deployed), 'current', or
// 'unknown' (the server couldn't be reached or answered oddly). 'unknown' must
// never be shown as "latest": a phone stuck on an old build would never know.
// applyUpdate() is the only way to move to the new build: a plain reload can
// be answered by the offline cache with the old app shell.
export type UpdateCheck = 'ready' | 'current' | 'unknown'
/** The build the server reported at the last check, shown in Settings. */
export const serverBuild = ref('')

export default defineNuxtPlugin(() => {
  const current = useRuntimeConfig().public.appVersion
  const updateReady = useState('updateReady', () => false)
  let last = 0

  async function check(force = false): Promise<UpdateCheck> {
    if (import.meta.dev) return 'current'
    if (!force && Date.now() - last < 30_000) return updateReady.value ? 'ready' : 'current'
    last = Date.now()
    try {
      // Asked of the server itself (server/api/version.get.ts, never cached).
      // The static /version.json can be answered by Vercel's CDN cache.
      const r = await fetch(`/api/version?t=${Date.now()}`, { cache: 'no-store' })
      const id = r.ok ? (await r.json() as { id?: unknown })?.id : undefined
      if (typeof id !== 'string' || !id) return updateReady.value ? 'ready' : 'unknown'
      serverBuild.value = id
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
