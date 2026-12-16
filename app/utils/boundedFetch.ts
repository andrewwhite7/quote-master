// Supabase auth and REST calls must not hang the first paint when the host
// is blocked. Storage uploads are left alone: a logo or photo can take longer
// than this, and the upload flow has its own timeout.

const DEADLINE_MS = 8_000

// Set while a refresh request failed in the browser. The auth client then
// tries to delete the saved session; the startup plugin ignores that delete
// so Try again still has the token.
let holdAuthCookie = false

export function shouldHoldAuthCookie(): boolean {
  return holdAuthCookie
}

function markRefreshUnreachable() {
  holdAuthCookie = true
  const timer = setTimeout(() => { holdAuthCookie = false }, 3_000)
  if (typeof timer === 'object' && 'unref' in timer) timer.unref()
}

function refreshUrl(url: string): boolean {
  return url.includes('/auth/v1/token')
}

function unreachableRefresh(): Response {
  markRefreshUnreachable()
  return new Response(JSON.stringify({ msg: 'Failed to fetch', error: 'unreachable' }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  })
}

export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

/** Auth, REST, and realtime HTTP. Not Storage object uploads. */
export function shouldBoundSupabaseFetch(url: string): boolean {
  try {
    const parsed = new URL(url, 'http://localhost')
    const host = parsed.hostname
    const supabase = host === 'supabase.co' || host.endsWith('.supabase.co')
    if (!supabase) return false
    return !parsed.pathname.includes('/storage/')
  } catch {
    return false
  }
}

export function isUnreachable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { name?: string, message?: string, status?: number }
  if (e.name === 'AbortError' || e.name === 'TimeoutError' || e.name === 'AuthRetryableFetchError') return true
  if (e.status === 0 || (typeof e.status === 'number' && e.status >= 500)) return true
  const msg = (e.message ?? '').toLowerCase()
  return msg.includes('failed to fetch') || msg.includes('network') || msg.includes('unreachable') || msg.includes('timeout') || msg.includes('aborted')
}

/**
 * When getSession has no session: a blocked host with a saved membership
 * still opens. A blocked host with nothing saved shows the retry screen.
 * A real sign-out does neither.
 */
export function missingAuthResult(afterSignIn: boolean, cached: boolean, error: unknown): { useCache: boolean, reachError: boolean } {
  const network = isUnreachable(error)
  if (!afterSignIn && cached && network) return { useCache: true, reachError: false }
  return { useCache: false, reachError: network }
}

export function boundedFetch(base: typeof fetch, input: RequestInfo | URL, init?: RequestInit, ms = DEADLINE_MS): Promise<Response> {
  const url = requestUrl(input)
  if (!shouldBoundSupabaseFetch(url)) return base(input, init)
  const deadline = AbortSignal.timeout(ms)
  const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
  return base(input, { ...init, signal }).catch((error: unknown) => {
    // The caller's own abort (navigation, billing's 5s signal) stays as-is.
    if (init?.signal?.aborted && !deadline.aborted) throw error
    // A failed refresh retries inside the auth client for about 30s, and the
    // app cannot paint until that finishes. A single 400 stops the loop.
    // The message still counts as unreachable, and the saved cookie is kept.
    if (refreshUrl(url)) return unreachableRefresh()
    if (deadline.aborted) throw new TypeError('Failed to fetch')
    throw error
  })
}
