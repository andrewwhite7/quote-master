import { isNativeApp } from '~/utils/nativeApp'

export default defineNuxtPlugin(() => {
  // Capacitor already ships a fixed web bundle; a competing service worker
  // fights the native shell and the update banner. Web / PWA unchanged.
  if (import.meta.dev || isNativeApp() || !('serviceWorker' in navigator)) return
  const version = useRuntimeConfig().public.appVersion
  // The query string is the service worker's version. A new deploy registers
  // a new worker, which pre-caches that build before taking over.
  navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(version)}`).catch(() => {})
})

