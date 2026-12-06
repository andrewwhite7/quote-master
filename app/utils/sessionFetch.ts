// The data requests carry Sync's 20s abort signal. The session refresh does
// not: the client awaits it before attaching that signal. A dead network
// leaves that refresh open for about 8s. Only those auth calls get a short
// timeout. Going offline aborts them too.

const SESSION_MS = 3_000
let sessionAbort = new AbortController()

export function isSessionFetch(url: string) {
  return /\/auth\/v1\/(?:token|user)(?:\?|$)/.test(url)
}

export function abortSessionFetches() {
  sessionAbort.abort()
  sessionAbort = new AbortController()
}

export function sessionAwareFetch(base: typeof fetch, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!isSessionFetch(url)) return base(input, init)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SESSION_MS)
  const stop = () => {
    clearTimeout(timer)
    controller.abort()
  }
  if (sessionAbort.signal.aborted) stop()
  else sessionAbort.signal.addEventListener('abort', stop, { once: true })
  if (init?.signal) {
    if (init.signal.aborted) stop()
    else init.signal.addEventListener('abort', stop, { once: true })
  }
  return new Promise((resolve, reject) => {
    const fail = (error: unknown) => {
      clearTimeout(timer)
      reject(error)
    }
    if (controller.signal.aborted) {
      fail(new DOMException('The operation was aborted.', 'AbortError'))
      return
    }
    controller.signal.addEventListener('abort', () => fail(new DOMException('The operation was aborted.', 'AbortError')), { once: true })
    base(input, { ...init, signal: controller.signal }).then(resolve, fail)
  })
}
