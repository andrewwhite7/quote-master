// Detects a new deploy and offers a one-tap update.
//
// iOS keeps home-screen apps suspended in memory, so a new version only loads
// after a real restart. Every time the app comes back on screen (and on launch)
// we compare this build's id with the deployed one in /_nuxt/builds/latest.json.
export default defineNuxtPlugin(() => {
  const current = useRuntimeConfig().app.buildId
  const updateReady = useState('updateReady', () => false)
  let last = 0

  async function check(force = false) {
    if (import.meta.dev || (!force && Date.now() - last < 30_000)) return updateReady.value
    last = Date.now()
    try {
      const r = await fetch('/_nuxt/builds/latest.json', { cache: 'no-store' })
      if (r.ok) {
        const { id } = await r.json()
        if (id && id !== current) updateReady.value = true
      }
    } catch { /* offline: try again next time */ }
    return updateReady.value
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
  addEventListener('online', () => check())
  setTimeout(() => check(), 3000)

  return { provide: { checkForUpdate: check } }
})
