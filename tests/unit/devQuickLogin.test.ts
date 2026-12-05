import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  FAILURE_DELAY_MS,
  FAILURE_LIMIT,
  FAILURE_MESSAGE,
  FAILURE_WINDOW_MS,
  LIMITED_DELAY_MS,
  MIN_PASSPHRASE_LENGTH,
  PROD_SUPABASE_REF,
  confirmRedirect,
  devLoginForm,
  chosenStaff,
  devQuickLoginEnabled,
  exactEmailPattern,
  handleDevQuickLogin,
  passphraseMatches,
  parseAllowlist,
  remainingDelay,
  runtimeSupabaseAllowed,
  tokenForOwner,
  type SignInOutcome,
  type DevLoginInput,
  type DevLoginResult,
  type DevQuickLoginEnv,
} from '../../server/utils/devQuickLogin'

const PASS = 'x'.repeat(MIN_PASSPHRASE_LENGTH)
const DEV_URL = 'https://cotooydvktvngmtwahmg.supabase.co'
const PROD_URL = `https://${PROD_SUPABASE_REF}.supabase.co`

function jwt(ref: string) {
  const body = Buffer.from(JSON.stringify({ ref, role: 'service_role' })).toString('base64url')
  return `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${body}.sig`
}

const enabledEnv: DevQuickLoginEnv = {
  VERCEL_ENV: 'preview',
  DEV_QUICK_LOGIN_ENABLED: 'true',
  DEV_QUICK_LOGIN_PASSPHRASE: PASS,
  DEV_QUICK_LOGIN_EMAILS: 'owner@example.com, second.owner@example.com',
  SUPABASE_URL: DEV_URL,
}

const minted = (tokenHash = 'token-hash'): SignInOutcome => ({ ok: true, tokenHash })

function posted(over: Partial<DevLoginInput> = {}): DevLoginInput {
  return {
    path: '/dev-login',
    method: 'POST',
    env: enabledEnv,
    runtimeSupabaseUrl: DEV_URL,
    body: { email: 'owner@example.com', passphrase: PASS },
    ip: '203.0.113.5',
    now: 1_700_000_000_000,
    buckets: new Map(),
    signIn: async () => minted(),
    ...over,
  }
}

/** What the browser is allowed to see. Logs stay on the server. */
function httpOf(result: DevLoginResult) {
  if (result.type !== 'form') return result
  return { type: result.type, status: result.status, error: result.error, delayMs: result.delayMs }
}

describe('dev quick login gate', () => {
  it('stays off in production even when every secret is set', () => {
    expect(devQuickLoginEnabled({ ...enabledEnv, VERCEL_ENV: 'production' })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, VERCEL_ENV: 'Production' })).toBe(false)
  })

  it('fails closed when a required variable is missing or not exactly true', () => {
    expect(devQuickLoginEnabled({ ...enabledEnv, VERCEL_ENV: undefined })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, VERCEL_ENV: '' })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_ENABLED: undefined })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_ENABLED: 'false' })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_ENABLED: 'TRUE' })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_ENABLED: ' true' })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_PASSPHRASE: undefined })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_PASSPHRASE: 'x'.repeat(23) })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_PASSPHRASE: ` ${'x'.repeat(23)} ` })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_PASSPHRASE: ` ${PASS}\n` })).toBe(true)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_EMAILS: "'owner@example.com'" })).toBe(true)
    expect(parseAllowlist(`'owner@example.com', "second.owner@example.com", 'not an email'`)).toEqual([
      'owner@example.com',
      'second.owner@example.com',
    ])
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_EMAILS: undefined })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, DEV_QUICK_LOGIN_EMAILS: 'not-an-email, ,' })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, SUPABASE_URL: undefined })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, SUPABASE_URL: '' })).toBe(false)
  })

  it('fails closed when any project setting points at production', () => {
    expect(devQuickLoginEnabled({ ...enabledEnv, SUPABASE_URL: PROD_URL })).toBe(false)
    expect(devQuickLoginEnabled({ ...enabledEnv, SUPABASE_URL: `${PROD_URL}/rest/v1/` })).toBe(false)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      NUXT_PUBLIC_SUPABASE_URL: PROD_URL,
    })).toBe(false)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      SUPABASE_URL: 'https://db.example.com',
      SUPABASE_SECRET_KEY: jwt(PROD_SUPABASE_REF),
    })).toBe(false)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      SUPABASE_PROJECT_REF: PROD_SUPABASE_REF,
    })).toBe(false)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      POSTGRES_URL: `postgres://postgres.${PROD_SUPABASE_REF}:secret@aws-0.pooler.supabase.com:6543/postgres`,
    })).toBe(false)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      NUXT_SUPABASE_SECRET_KEY: jwt(PROD_SUPABASE_REF),
    })).toBe(false)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      NUXT_SUPABASE_SERVICE_KEY: jwt(PROD_SUPABASE_REF),
    })).toBe(false)
    // A new sb_secret_ key has no project ref. The env gate cannot see it.
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      SUPABASE_SECRET_KEY: 'sb_secret_not_a_jwt',
      NUXT_SUPABASE_SECRET_KEY: 'sb_secret_also_not_a_jwt',
    })).toBe(true)
  })

  it('is on for preview and development against the dev project', () => {
    expect(devQuickLoginEnabled(enabledEnv)).toBe(true)
    expect(devQuickLoginEnabled({ ...enabledEnv, VERCEL_ENV: 'development' })).toBe(true)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      SUPABASE_URL: 'https://db.example.com',
      SUPABASE_SECRET_KEY: jwt('cotooydvktvngmtwahmg'),
    })).toBe(true)
    expect(devQuickLoginEnabled({
      ...enabledEnv,
      SUPABASE_URL: undefined,
      NUXT_PUBLIC_SUPABASE_URL: DEV_URL,
    })).toBe(true)
  })
})

describe('dev quick login attempts', () => {
  it('returns 404 for production and does not mint a session', async () => {
    const signIn = vi.fn(async () => minted())
    const result = await handleDevQuickLogin(posted({
      env: { ...enabledEnv, VERCEL_ENV: 'production' },
      signIn,
    }))
    expect(result).toEqual({ type: 'not-found', status: 404 })
    expect(signIn).not.toHaveBeenCalled()
  })

  it('returns 404 when the runtime config URL is the production project or missing', async () => {
    const signIn = vi.fn(async () => minted())
    const prod = await handleDevQuickLogin(posted({ runtimeSupabaseUrl: PROD_URL, signIn }))
    const missing = await handleDevQuickLogin(posted({ runtimeSupabaseUrl: undefined, signIn }))
    const blank = await handleDevQuickLogin(posted({ runtimeSupabaseUrl: '  ', signIn }))
    expect(prod).toEqual({ type: 'not-found', status: 404 })
    expect(missing).toEqual({ type: 'not-found', status: 404 })
    expect(blank).toEqual({ type: 'not-found', status: 404 })
    expect(signIn).not.toHaveBeenCalled()
    expect(runtimeSupabaseAllowed(DEV_URL)).toBe(true)
    expect(runtimeSupabaseAllowed(`https://${PROD_SUPABASE_REF}.supabase.co/auth/v1`)).toBe(false)
  })

  it('returns 404 for a production Supabase URL on a preview deployment', async () => {
    const signIn = vi.fn(async () => minted())
    const result = await handleDevQuickLogin(posted({
      env: { ...enabledEnv, SUPABASE_URL: PROD_URL },
      signIn,
    }))
    expect(result).toEqual({ type: 'not-found', status: 404 })
    expect(signIn).not.toHaveBeenCalled()
  })

  it('returns 404 for POST when the flag is missing', async () => {
    const signIn = vi.fn(async () => minted())
    const result = await handleDevQuickLogin(posted({
      env: { ...enabledEnv, DEV_QUICK_LOGIN_ENABLED: undefined },
      signIn,
    }))
    expect(result).toEqual({ type: 'not-found', status: 404 })
    expect(signIn).not.toHaveBeenCalled()
  })

  it('shows the form on GET and ignores other paths', async () => {
    const signIn = vi.fn(async () => minted())
    expect(await handleDevQuickLogin(posted({ method: 'GET', signIn }))).toEqual({
      type: 'form', status: 200, error: '', delayMs: 0,
    })
    expect(await handleDevQuickLogin(posted({ path: '/login', signIn }))).toEqual({ type: 'ignore' })
    expect(await handleDevQuickLogin(posted({ method: 'PUT', signIn }))).toEqual({
      type: 'method-not-allowed', status: 405,
    })
    expect(signIn).not.toHaveBeenCalled()
  })

  it('gives the same page for every failure and logs a different reason', async () => {
    const signIn = vi.fn(async (): Promise<SignInOutcome> => ({
      ok: false,
      reason: 'not_active_owner_or_admin',
      memberships: [{ role: 'tech', active: true }],
    }))
    const wrongPass = await handleDevQuickLogin(posted({
      body: { email: 'owner@example.com', passphrase: 'not-the-passphrase' },
      signIn,
    }))
    const unknownEmail = await handleDevQuickLogin(posted({
      body: { email: 'someone-else@example.com', passphrase: PASS },
      signIn,
    }))
    const notStaff = await handleDevQuickLogin(posted({
      body: { email: 'second.owner@example.com', passphrase: PASS },
      signIn,
    }))
    const empty = await handleDevQuickLogin(posted({ body: { email: '', passphrase: '' }, signIn }))
    const thrown = await handleDevQuickLogin(posted({
      signIn: async () => { throw new Error('connection refused to supabase') },
    }))
    const linkFailed = await handleDevQuickLogin(posted({
      signIn: async () => ({ ok: false, reason: 'generate_link_failed', error: 'smtp down' }),
    }))
    const timedOut = await handleDevQuickLogin(posted({
      signIn: async () => ({ ok: false, reason: 'sign_in_timeout' }),
    }))
    const lookupFailed = await handleDevQuickLogin(posted({
      signIn: async () => ({ ok: false, reason: 'members_lookup_failed', error: 'permission denied' }),
    }))

    const expected = { type: 'form', status: 401, error: FAILURE_MESSAGE, delayMs: FAILURE_DELAY_MS }
    for (const result of [wrongPass, unknownEmail, notStaff, empty, thrown, linkFailed, timedOut, lookupFailed]) {
      expect(httpOf(result)).toEqual(expected)
      expect(JSON.stringify(httpOf(result))).not.toMatch(/bad_passphrase|email_not_allowlisted|not_active_owner_or_admin|generate_link_failed|members_lookup_failed|sign_in_timeout/)
    }
    expect(wrongPass.log?.failure).toEqual({ reason: 'bad_passphrase' })
    expect(wrongPass.log?.email).toBeUndefined()
    expect(empty.log?.failure).toEqual({ reason: 'bad_passphrase' })
    expect(unknownEmail.log?.failure).toEqual({ reason: 'email_not_allowlisted' })
    expect(unknownEmail.log?.email).toBe('someone-else@example.com')
    expect(notStaff.log?.failure).toEqual({ reason: 'not_active_owner_or_admin', memberships: [{ role: 'tech', active: true }] })
    expect(thrown.log?.failure).toEqual({ reason: 'members_lookup_failed', error: 'connection refused to supabase' })
    expect(linkFailed.log?.failure).toEqual({ reason: 'generate_link_failed', error: 'smtp down' })
    expect(timedOut.log?.failure).toEqual({ reason: 'sign_in_timeout' })
    expect(lookupFailed.log?.failure).toEqual({ reason: 'members_lookup_failed', error: 'permission denied' })
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(signIn).toHaveBeenCalledWith('second.owner@example.com')
  })

  it('treats surrounding whitespace on the passphrase as the same secret', async () => {
    const signIn = vi.fn(async () => minted())
    const result = await handleDevQuickLogin(posted({
      env: { ...enabledEnv, DEV_QUICK_LOGIN_PASSPHRASE: `  ${PASS}\n` },
      body: { email: 'owner@example.com', passphrase: ` ${PASS} ` },
      signIn,
    }))
    expect(result.type).toBe('redirect')
    expect(signIn).toHaveBeenCalledWith('owner@example.com')
  })

  it('signs in an allowlisted owner and clears the failure count', async () => {
    const buckets = new Map()
    const signIn = vi.fn(async () => minted('hashed/token?x=1'))
    for (let i = 0; i < FAILURE_LIMIT - 1; i++) {
      await handleDevQuickLogin(posted({
        body: { email: 'owner@example.com', passphrase: 'nope' },
        buckets,
        signIn,
      }))
    }
    const result = await handleDevQuickLogin(posted({
      body: { email: ' Owner@Example.com ', passphrase: PASS },
      buckets,
      signIn,
    }))
    expect(result).toEqual({
      type: 'redirect',
      status: 303,
      to: '/confirm?token_hash=hashed%2Ftoken%3Fx%3D1&type=magiclink&next=/',
      log: { level: 'info', event: 'signed-in', email: 'owner@example.com' },
    })
    expect(signIn).toHaveBeenCalledWith('owner@example.com')
    expect(buckets.size).toBe(0)
  })

  it('rate limits an address without revealing which field was wrong', async () => {
    const buckets = new Map()
    const signIn = vi.fn(async () => minted())
    for (let i = 0; i < FAILURE_LIMIT; i++) {
      const attempt = await handleDevQuickLogin(posted({
        body: { email: `nobody-${i}@example.com`, passphrase: 'nope' },
        buckets,
        signIn,
      }))
      expect(httpOf(attempt)).toEqual({
        type: 'form', status: 401, error: FAILURE_MESSAGE, delayMs: FAILURE_DELAY_MS,
      })
    }
    const blocked = await handleDevQuickLogin(posted({ buckets, signIn }))
    expect(httpOf(blocked)).toEqual({
      type: 'form', status: 429, error: FAILURE_MESSAGE, delayMs: LIMITED_DELAY_MS,
    })
    expect(blocked.log?.failure).toEqual({ reason: 'rate_limited' })
    expect(JSON.stringify(httpOf(blocked))).not.toContain('owner@example.com')
    expect(signIn).not.toHaveBeenCalled()

    const otherIp = await handleDevQuickLogin(posted({
      ip: '203.0.113.9',
      body: { email: 'owner@example.com', passphrase: 'still-wrong' },
      buckets,
      signIn,
    }))
    expect(httpOf(otherIp).status).toBe(401)

    const afterWindow = await handleDevQuickLogin(posted({
      now: posted().now + FAILURE_WINDOW_MS,
      buckets,
      signIn,
    }))
    expect(afterWindow.type).toBe('redirect')
    expect(signIn).toHaveBeenCalledTimes(1)
  })
})

describe('dev quick login helpers', () => {
  it('compares passphrases of different lengths without throwing', () => {
    expect(passphraseMatches('short', PASS)).toBe(false)
    expect(passphraseMatches(PASS, PASS)).toBe(true)
    expect(passphraseMatches(`${PASS}extra`, PASS)).toBe(false)
  })

  it('accepts an active admin and prefers an owner when both exist', () => {
    const email = 'person@example.com'
    expect(chosenStaff([], email)).toBeNull()
    expect(chosenStaff([{ email, role: 'owner', active: false }], email)).toBeNull()
    expect(chosenStaff([{ email, role: 'tech', active: true }], email)).toBeNull()
    expect(chosenStaff([{ email, role: 'admin', active: true }], email)?.role).toBe('admin')
    expect(chosenStaff([
      { email, role: 'admin', active: true },
      { email, role: 'owner', active: true },
    ], email)?.role).toBe('owner')
    expect(chosenStaff([{ email: 'axb@example.com', role: 'owner', active: true }], 'a_b@example.com')).toBeNull()
  })

  it('escapes wildcard characters in the email filter', () => {
    expect(exactEmailPattern('a_b%@x.com')).toBe('a\\_b\\%@x.com')
    expect(exactEmailPattern('owner@example.com')).toBe('owner@example.com')
  })

  it('mints a token only for the auth user on the chosen membership', async () => {
    const getUser = vi.fn(async (id: string) => ({ email: id === 'owner-user' ? 'auth-owner@example.com' : 'auth-admin@example.com' }))
    const create = vi.fn(async (authEmail: string) => ({ tokenHash: `hash-${authEmail}` }))
    const same = async (id: string) => ({ email: id === 'owner-user' ? 'auth-owner@example.com' : 'auth-admin@example.com' })

    const lookalike = await tokenForOwner('a_b@example.com', async () => ({
      rows: [
        { email: 'axb@example.com', role: 'owner', active: true, user_id: 'other-user' },
        { email: 'A_B@example.com', role: 'tech', active: true, user_id: 'tech-user' },
      ],
    }), getUser, create)
    expect(lookalike).toEqual({
      ok: false,
      reason: 'not_active_owner_or_admin',
      memberships: [{ role: 'tech', active: true }],
    })
    expect(getUser).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()

    const admin = await tokenForOwner('a_b@example.com', async () => ({
      rows: [{ email: 'A_B@example.com', role: 'admin', active: true, user_id: 'admin-user' }],
    }), getUser, create)
    expect(admin).toEqual({ ok: true, tokenHash: 'hash-auth-admin@example.com' })
    expect(getUser).toHaveBeenCalledWith('admin-user')
    expect(create).toHaveBeenCalledWith('auth-admin@example.com')

    const owner = await tokenForOwner('person@example.com', async () => ({
      rows: [
        { email: 'Person@Example.com', role: 'admin', active: true, user_id: 'admin-user' },
        { email: 'person@example.com', role: 'owner', active: true, user_id: 'owner-user' },
      ],
    }), same, create)
    expect(owner).toEqual({ ok: true, tokenHash: 'hash-auth-owner@example.com' })
    expect(create).toHaveBeenLastCalledWith('auth-owner@example.com')

    const missingUser = await tokenForOwner('a_b@example.com', async () => ({
      rows: [{ email: 'a_b@example.com', role: 'admin', active: true, user_id: 'gone' }],
    }), async () => ({ error: 'user not found' }), create)
    expect(missingUser).toEqual({ ok: false, reason: 'auth_user_lookup_failed', error: 'user not found' })

    const broken = await tokenForOwner('a_b@example.com', async () => ({ rows: [], error: 'permission denied' }), getUser, create)
    expect(broken).toEqual({ ok: false, reason: 'members_lookup_failed', error: 'permission denied' })

    const noLink = await tokenForOwner('a_b@example.com', async () => ({
      rows: [{ email: 'a_b@example.com', role: 'admin', active: true, user_id: 'admin-user' }],
    }), async () => ({ email: 'auth-admin@example.com' }), async () => ({ error: 'smtp down' }))
    expect(noLink).toEqual({ ok: false, reason: 'generate_link_failed', error: 'smtp down' })
  })

  it('pads failures to the same delay and escapes the form', () => {
    expect(remainingDelay(FAILURE_DELAY_MS, 0)).toBe(FAILURE_DELAY_MS)
    expect(remainingDelay(FAILURE_DELAY_MS, 400)).toBe(FAILURE_DELAY_MS - 400)
    expect(remainingDelay(FAILURE_DELAY_MS, 5000)).toBe(0)
    expect(remainingDelay(0, 10)).toBe(0)
    expect(confirmRedirect('')).toBeNull()
    expect(confirmRedirect('abc/../x?y=1')).toBe('/confirm?token_hash=abc%2F..%2Fx%3Fy%3D1&type=magiclink&next=/')

    const html = devLoginForm(FAILURE_MESSAGE)
    expect(html).toContain('Sign-in failed.')
    expect(html).toContain('type="password"')
    expect(html).not.toContain('owner@example.com')
    expect(html).not.toContain(PASS)
    expect(devLoginForm('<script>alert(1)</script>')).toContain('&lt;script&gt;')
    expect(devLoginForm('<script>alert(1)</script>')).not.toContain('<script>')
  })

  it('keeps /dev-login off the service worker cache', () => {
    const sw = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')
    expect(sw).toContain("'/dev-login'")
  })
})
