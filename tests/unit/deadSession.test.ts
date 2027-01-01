import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundedFetch, noteReachable } from '../../app/utils/boundedFetch'
import {
  DEAD_SESSION_MESSAGE,
  beginDeadSessionHandle,
  clearDeadRefresh,
  clearDeadSessionNotice,
  deadRefreshSeen,
  deadSessionHandleActive,
  isDeadRefreshFailure,
  isRefreshTokenRequest,
  noteRemoteDeadSession,
  readDeadSessionNotice,
  releaseDeadSessionHandle,
  rememberDeadSessionNotice,
} from '../../app/utils/deadSession'
import { shouldWipeOnSignedOut } from '../../app/utils/signedOut'
import { readFileSync } from 'node:fs'

afterEach(() => {
  clearDeadRefresh()
  noteReachable()
})

describe('dead refresh token (#613)', () => {
  it('recognizes the refresh URL and the Invalid Refresh Token body', () => {
    expect(isRefreshTokenRequest('https://abc.supabase.co/auth/v1/token?grant_type=refresh_token')).toBe(true)
    expect(isRefreshTokenRequest('https://abc.supabase.co/auth/v1/token?grant_type=password')).toBe(false)
    expect(isDeadRefreshFailure(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Refresh Token Not Found' })).toBe(true)
    expect(isDeadRefreshFailure(400, { code: 'refresh_token_already_used' })).toBe(true)
    expect(isDeadRefreshFailure(503, { message: 'Invalid Refresh Token' })).toBe(false)
    expect(isDeadRefreshFailure(400, { message: 'bad request' })).toBe(false)
  })

  it('marks the session dead on the first 400 and does not send the token again', async () => {
    const base = vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'Invalid Refresh Token: Refresh Token Not Found',
      code: 'refresh_token_not_found',
    }), { status: 400, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch

    const first = await boundedFetch(base, 'https://abc.supabase.co/auth/v1/token?grant_type=refresh_token')
    expect(first.status).toBe(400)
    expect(deadRefreshSeen()).toBe(true)
    expect(base).toHaveBeenCalledTimes(1)

    const second = await boundedFetch(base, 'https://abc.supabase.co/auth/v1/token?grant_type=refresh_token')
    expect(second.status).toBe(400)
    expect(base).toHaveBeenCalledTimes(1)
  })

  it('keeps unsynced work on a dead-session sign-out and uses a friendly login message', () => {
    expect(shouldWipeOnSignedOut(false, false, true)).toBe(false)
    expect(shouldWipeOnSignedOut(true, false, true)).toBe(true)
    expect(shouldWipeOnSignedOut(false, false, false)).toBe(true)
    expect(DEAD_SESSION_MESSAGE).toMatch(/session expired/i)
    expect(DEAD_SESSION_MESSAGE).toMatch(/unsynced work stays/i)
  })

  it('a receiving tab marks the session dead, so a following SIGNED_OUT does not wipe', () => {
    expect(deadRefreshSeen()).toBe(false)
    noteRemoteDeadSession()
    expect(deadRefreshSeen()).toBe(true)
    expect(shouldWipeOnSignedOut(false, false, deadRefreshSeen())).toBe(false)
  })

  it('releases the in-flight guard so a later dead refresh can still be handled', () => {
    expect(beginDeadSessionHandle()).toBe(true)
    expect(beginDeadSessionHandle()).toBe(false)
    releaseDeadSessionHandle()
    expect(deadSessionHandleActive()).toBe(false)
    expect(beginDeadSessionHandle()).toBe(true)
  })

  it('keeps the session-expired message for a tab that reaches sign-in after the redirect', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    })
    rememberDeadSessionNotice()
    expect(readDeadSessionNotice()).toBe(DEAD_SESSION_MESSAGE)
    clearDeadSessionNotice()
    expect(readDeadSessionNotice()).toBe('')
    vi.unstubAllGlobals()
  })

  it('the session plugin marks a remote notice dead and releases handling on an early return', () => {
    const plugin = readFileSync(new URL('../../app/plugins/session.client.ts', import.meta.url), 'utf8')
    const dead = readFileSync(new URL('../../app/utils/deadSession.ts', import.meta.url), 'utf8')
    expect(dead).toContain('noteRemoteDeadSession()')
    expect(plugin).toContain('releaseDeadSessionHandle()')
    expect(plugin).toContain('shouldWipeOnSignedOut(isUserSigningOut(), authHostUnreachable(), deadRefreshSeen())')
    expect(plugin).toContain('rememberDeadSessionNotice()')
    expect(plugin).toContain("query: { error: DEAD_SESSION_MESSAGE }")
    expect(plugin).toContain('if (deadRefreshSeen()) void handleDeadSession()')
    expect(plugin).toContain("if (event === 'SIGNED_IN') clearDeadSessionNotice()")
    const finish = readFileSync(new URL('../../app/composables/useFinishSignIn.ts', import.meta.url), 'utf8')
    expect(finish).toContain('clearDeadSessionNotice()')
  })
})
