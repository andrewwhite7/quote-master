// A dead refresh token must not be retried. supabase-js keeps the session
// while the access token is still valid (proactive refresh), then tries the
// same dead token again after a cooldown. That is the repeating 400 QA saw.
// Once the token is rejected, this device signs out locally, keeps unsynced
// work, and other tabs follow.

export const DEAD_SESSION_MESSAGE = 'Your session expired. Sign in again. Unsynced work stays on this device.'
export const DEAD_SESSION_EVENT = 'qm:dead-session'
export const DEAD_SESSION_CHANNEL = 'qm.dead-session'
/** Survives the sign-out redirect so a tab that lands on /login still shows the message. */
export const DEAD_SESSION_NOTICE_KEY = 'qm.deadSessionNotice'

export function rememberDeadSessionNotice(): void {
  try { localStorage.setItem(DEAD_SESSION_NOTICE_KEY, DEAD_SESSION_MESSAGE) } catch { /* storage disabled */ }
}

export function readDeadSessionNotice(): string {
  try { return localStorage.getItem(DEAD_SESSION_NOTICE_KEY) || '' } catch { return '' }
}

export function clearDeadSessionNotice(): void {
  try { localStorage.removeItem(DEAD_SESSION_NOTICE_KEY) } catch { /* storage disabled */ }
}

const DEAD_REFRESH = /invalid refresh token|refresh[_ ]token[_ ]not[_ ]found|refresh token not found|refresh[_ ]token[_ ]already[_ ]used|already used/i

let dead = false
let handling = false

export function deadRefreshSeen(): boolean {
  return dead
}

export function markDeadRefresh(): void {
  dead = true
}

export function clearDeadRefresh(): void {
  dead = false
  handling = false
}

export function beginDeadSessionHandle(): boolean {
  if (handling) return false
  handling = true
  return true
}

/** Drop the in-flight guard without clearing the dead flag. */
export function releaseDeadSessionHandle(): void {
  handling = false
}

export function deadSessionHandleActive(): boolean {
  return handling
}

/** A sibling tab reported a dead refresh token. Mark this tab dead before handling. */
export function noteRemoteDeadSession(): void {
  markDeadRefresh()
}

export function isRefreshTokenRequest(url: string): boolean {
  try {
    const parsed = new URL(url, 'http://localhost')
    return parsed.pathname.includes('/auth/v1/token') && parsed.searchParams.get('grant_type') === 'refresh_token'
  } catch {
    return false
  }
}

export function isDeadRefreshFailure(status: number, body: unknown): boolean {
  if (status !== 400 && status !== 401) return false
  if (body == null) return false
  if (typeof body === 'string') return DEAD_REFRESH.test(body)
  if (typeof body !== 'object') return false
  const row = body as { error?: unknown, error_description?: unknown, msg?: unknown, message?: unknown, code?: unknown, error_code?: unknown }
  const text = [row.error, row.error_description, row.msg, row.message, row.code, row.error_code]
    .map((v) => String(v ?? ''))
    .join(' ')
  return DEAD_REFRESH.test(text)
}

export function isAlreadyUsedRefresh(body: unknown): boolean {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? {})
  return /already[_ ]used/i.test(text)
}

export function deadRefreshResponse(): Response {
  return new Response(JSON.stringify({
    error: 'invalid_grant',
    error_description: 'Invalid Refresh Token: Refresh Token Not Found',
    code: 'refresh_token_not_found',
  }), { status: 400, headers: { 'Content-Type': 'application/json' } })
}

export function announceDeadSession(): void {
  markDeadRefresh()
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(DEAD_SESSION_EVENT))
  try {
    const channel = new BroadcastChannel(DEAD_SESSION_CHANNEL)
    channel.postMessage({ type: 'dead-session' })
    channel.close()
  } catch {
    // BroadcastChannel is missing in some test environments.
  }
}

export function listenDeadSession(onDead: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onEvent = () => {
    noteRemoteDeadSession()
    onDead()
  }
  window.addEventListener(DEAD_SESSION_EVENT, onEvent)
  let channel: BroadcastChannel | null = null
  try {
    channel = new BroadcastChannel(DEAD_SESSION_CHANNEL)
    channel.onmessage = () => {
      noteRemoteDeadSession()
      onDead()
    }
  } catch {
    channel = null
  }
  return () => {
    window.removeEventListener(DEAD_SESSION_EVENT, onEvent)
    channel?.close()
  }
}
