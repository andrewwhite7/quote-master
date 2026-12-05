import { ref } from 'vue'

// Detects a new deploy and offers a one-tap update.
//
// iOS keeps home-screen apps suspended in memory, so a new version only loads
// after a real restart. Every time the app comes back on screen (and on launch)
// we compare this build's id with the deployed one (page HTML and /api/version).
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
    // Two independent answers, because one alone has let an old build be
    // told it was current (Muse's QA, three builds in a row): the page HTML
    // (how a new build actually reaches a browser; its runtime config carries
    // the build id) and the server's /api/version. Either one newer = update.
    const [html, api] = await Promise.all([fromHtml(), fromApi()])
    const ids = [html, api].filter((x): x is string => !!x)
    if (!ids.length) return updateReady.value ? 'ready' : 'unknown'
    const newer = ids.find((id) => id !== current)
    serverBuild.value = newer ?? ids[0]!
    if (newer) updateReady.value = true
    return updateReady.value ? 'ready' : 'current'
  }

  // `dpl=` (empty) asks Vercel for the newest deployment. Without it, Vercel's
  // skew protection sends this browser's requests to the deployment it last
  // loaded (a __vdpl cookie set on every page load), so an old build asking
  // "what's deployed?" was answered by itself: "latest" (Muse's QA, Dec 4).
  async function fromHtml(): Promise<string | undefined> {
    try {
      const r = await fetch(`/?__v=${Date.now()}&dpl=`, { cache: 'no-store' })
      return r.ok ? (await r.text()).match(/appVersion:"([^"]+)"/)?.[1] : undefined
    } catch { return undefined }
  }
  async function fromApi(): Promise<string | undefined> {
    try {
      const r = await fetch(`/api/version?t=${Date.now()}&dpl=`, { cache: 'no-store' })
      const id = r.ok ? (await r.json() as { id?: unknown })?.id : undefined
      return typeof id === 'string' && id ? id : undefined
    } catch { return undefined }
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
