export default defineNuxtPlugin(() => {
  if (import.meta.dev || !('serviceWorker' in navigator)) return
  const version = useRuntimeConfig().public.appVersion
  // The query string is the service worker's version. A new deploy registers
  // a new worker, which pre-caches that build before taking over.
  navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(version)}`).catch(() => {})
})
