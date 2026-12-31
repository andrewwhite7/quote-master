import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundedFetch, noteReachable } from '../../app/utils/boundedFetch'
import {
  DEAD_SESSION_MESSAGE,
  clearDeadRefresh,
  deadRefreshSeen,
  isDeadRefreshFailure,
  isRefreshTokenRequest,
} from '../../app/utils/deadSession'
import { shouldWipeOnSignedOut } from '../../app/utils/signedOut'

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
})
