import { sessionAwareFetch } from '~/utils/sessionFetch'

// Installed once. Auth refreshes time out; everything else uses the caller's signal.
export default defineNuxtPlugin(() => {
  const current = globalThis.fetch as typeof fetch & { __qmSession?: boolean }
  if (current.__qmSession) return
  const base = current.bind(globalThis)
  const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => sessionAwareFetch(base, input, init)) as typeof fetch & { __qmSession?: boolean }
  wrapped.__qmSession = true
  globalThis.fetch = wrapped
})
