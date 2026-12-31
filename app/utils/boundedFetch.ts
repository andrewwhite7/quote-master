// Supabase auth and REST calls must not hang the first paint when the host
// is blocked. Storage uploads are left alone: a logo or photo can take longer
// than this, and the upload flow has its own timeout.
//
// A failed call is rethrown as a network error. It is never turned into an
// HTTP response: supabase-js treats a 400 on token refresh as a real auth
// failure, removes the session, and fires SIGNED_OUT.

import { announceDeadSession, deadRefreshResponse, deadRefreshSeen, isDeadRefreshFailure, isRefreshTokenRequest } from './deadSession'

const DEADLINE_MS = 8_000

let unreachableSince = 0

/** A Supabase auth or REST call just failed on the network. */
export function noteUnreachable(now = Date.now()) {
  unreachableSince = now
}

export function noteReachable() {
  unreachableSince = 0
}

/** True for a minute after the last unreachable Supabase call. */
export function authHostUnreachable(now = Date.now()): boolean {
  return unreachableSince !== 0 && now - unreachableSince < 60_000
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
 *
 * The cache is not matched to a user id here. Sign-out already deletes it,
 * so a leftover membership only exists for the person who was last on this
 * device. A user-id check would need a session, which is what we don't have.
 */
export function missingAuthResult(afterSignIn: boolean, cached: boolean, error: unknown): { useCache: boolean, reachError: boolean } {
  const network = isUnreachable(error)
  if (!afterSignIn && cached && network) return { useCache: true, reachError: false }
  return { useCache: false, reachError: network }
}

function hasAbortTimeout(): boolean {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
}

function hasAbortAny(): boolean {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function'
}

/** Abort after `ms`. Uses AbortSignal.timeout when the browser has it. */
export function abortAfter(ms: number): { signal: AbortSignal, cancel: () => void } {
  if (hasAbortTimeout()) return { signal: AbortSignal.timeout(ms), cancel: () => {} }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  if (typeof timer === 'object' && 'unref' in timer) timer.unref()
  return { signal: controller.signal, cancel: () => clearTimeout(timer) }
}

/** One signal that aborts when any of them does. Uses AbortSignal.any when present. */
export function anyAbortSignal(signals: AbortSignal[]): { signal: AbortSignal, cancel: () => void } {
  if (hasAbortAny()) return { signal: AbortSignal.any(signals), cancel: () => {} }
  const controller = new AbortController()
  const stop: Array<() => void> = []
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort()
      break
    }
    const onAbort = () => controller.abort()
    signal.addEventListener('abort', onAbort)
    stop.push(() => signal.removeEventListener('abort', onAbort))
  }
  return { signal: controller.signal, cancel: () => { for (const fn of stop) fn() } }
}

export async function boundedFetch(base: typeof fetch, input: RequestInfo | URL, init?: RequestInit, ms = DEADLINE_MS): Promise<Response> {
  const url = requestUrl(input)
  if (!shouldBoundSupabaseFetch(url)) return base(input, init)
  // A rejected refresh token is dead. Do not send it again: supabase-js would
  // otherwise retry after its cooldown while the access token is still valid.
  if (isRefreshTokenRequest(url) && deadRefreshSeen()) return deadRefreshResponse()
  const deadline = abortAfter(ms)
  const linked = init?.signal ? anyAbortSignal([init.signal, deadline.signal]) : { signal: deadline.signal, cancel: () => {} }
  try {
    const response = await base(input, { ...init, signal: linked.signal })
    noteReachable()
    if (isRefreshTokenRequest(url) && (response.status === 400 || response.status === 401)) {
      const body = await response.clone().json().catch(() => null)
      if (isDeadRefreshFailure(response.status, body)) announceDeadSession()
    }
    return response
  } catch (error) {
    // The caller's own abort (navigation, billing's 5s signal) stays as-is.
    if (init?.signal?.aborted && !deadline.signal.aborted) throw error
    noteUnreachable()
    // A thrown TypeError is what supabase-js wraps as AuthRetryableFetchError.
    // That keeps the session. An HTTP 4xx on this URL would delete it.
    if (error instanceof TypeError) throw error
    throw new TypeError('Failed to fetch')
  } finally {
    deadline.cancel()
    linked.cancel()
  }
}
