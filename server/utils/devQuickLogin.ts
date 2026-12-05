import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Dev-only passphrase sign-in (/dev-login).
 *
 * The page is missing unless every gate below is present. Production, a
 * missing variable, or any setting that points at the production Supabase
 * project is the same outcome: 404. Callers get one failure message so a
 * guess cannot tell a bad passphrase from an email that is not allowed.
 */

/** Production Supabase project. This route must never mint a session there. */
export const PROD_SUPABASE_REF = 'jsmzrhfyskidhjndpmzv'

export const MIN_PASSPHRASE_LENGTH = 24
export const FAILURE_MESSAGE = 'Sign-in failed.'
export const FAILURE_DELAY_MS = 1500
export const LIMITED_DELAY_MS = 5000
export const FAILURE_LIMIT = 8
export const FAILURE_WINDOW_MS = 10 * 60 * 1000
export const AUTH_USER_PAGE_SIZE = 200

const EMAIL_RE = /^[^\s@%\\]+@[^\s@%\\]+\.[^\s@%\\]+$/
const URL_KEYS = ['SUPABASE_URL', 'NUXT_PUBLIC_SUPABASE_URL'] as const
/** If any of these are set and name the production project, the page stays off. */
const PROD_HINT_KEYS = [
  'SUPABASE_PROJECT_REF',
  'POSTGRES_URL',
  'POSTGRES_URL_NON_POOLING',
  'POSTGRES_PRISMA_URL',
  'DATABASE_URL',
] as const
// Names @nuxtjs/supabase copies into runtimeConfig.supabase.secretKey / serviceKey.
// A new sb_secret_ key is not a JWT, so this check does not see a project ref in it.
const JWT_KEYS = [
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SERVICE_KEY',
  'NUXT_SUPABASE_SECRET_KEY',
  'NUXT_SUPABASE_SERVICE_KEY',
] as const

// Index signature so process.env (NodeJS.ProcessEnv) is accepted. Without it
// this is a weak type and TypeScript rejects ProcessEnv as having no properties
// in common with these named keys.
export interface DevQuickLoginEnv {
  [key: string]: string | undefined
  VERCEL_ENV?: string
  DEV_QUICK_LOGIN_ENABLED?: string
  DEV_QUICK_LOGIN_PASSPHRASE?: string
  DEV_QUICK_LOGIN_EMAILS?: string
  SUPABASE_URL?: string
  NUXT_PUBLIC_SUPABASE_URL?: string
  SUPABASE_PROJECT_REF?: string
  POSTGRES_URL?: string
  POSTGRES_URL_NON_POOLING?: string
  POSTGRES_PRISMA_URL?: string
  DATABASE_URL?: string
  SUPABASE_SECRET_KEY?: string
  SUPABASE_SERVICE_ROLE_KEY?: string
  SUPABASE_SERVICE_KEY?: string
  NUXT_SUPABASE_SECRET_KEY?: string
  NUXT_SUPABASE_SERVICE_KEY?: string
}

export interface FailureBucket {
  failures: number
  windowStart: number
}

export type FailureBuckets = Map<string, FailureBucket>

export interface MemberRow {
  role?: string | null
  active?: boolean | null
  email?: string | null
}

export type MembershipFlag = { role: string | null, active: boolean | null }

/** Server logs only. The HTTP body stays "Sign-in failed." for every one of these. */
export type FailureReason =
  | { reason: 'bad_passphrase' }
  | { reason: 'email_not_allowlisted' }
  | { reason: 'rate_limited' }
  | { reason: 'members_lookup_failed', error: string }
  | { reason: 'not_active_owner_or_admin', memberships: MembershipFlag[] }
  | { reason: 'generate_link_failed', error?: string }
  | { reason: 'sign_in_timeout' }

export type SignInOutcome =
  | { ok: true, tokenHash: string }
  | ({ ok: false } & FailureReason)

export interface DevLoginLog {
  level: 'info' | 'warn' | 'error'
  event: 'denied' | 'signed-in' | 'no-token'
  email?: string
  failure?: FailureReason
}

export type DevLoginResult =
  | { type: 'ignore' }
  | { type: 'not-found', status: 404 }
  | { type: 'method-not-allowed', status: 405 }
  | { type: 'form', status: 200 | 401 | 429, error: string, delayMs: number, log?: DevLoginLog }
  | { type: 'redirect', status: 303, to: string, log: DevLoginLog }

export interface DevLoginInput {
  path: string
  method: string
  env: DevQuickLoginEnv
  /** URL from useRuntimeConfig().public.supabase.url — what adminClient() connects to. */
  runtimeSupabaseUrl?: unknown
  body: { email?: string, passphrase?: string }
  ip: string
  now: number
  buckets: FailureBuckets
  signIn: (email: string) => Promise<SignInOutcome>
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase().slice(0, 254)
}

/** One matching quote on each end, then the email is normalized. `'a@b.co'` and `"a@b.co"` both count. */
function unwrapQuote(part: string): string {
  const trimmed = part.trim()
  if (trimmed.length >= 2) {
    const open = trimmed[0]
    const close = trimmed[trimmed.length - 1]
    if ((open === "'" && close === "'") || (open === '"' && close === '"')) return trimmed.slice(1, -1)
  }
  return trimmed
}

export function parseAllowlist(raw: string | undefined): string[] {
  if (!raw) return []
  const out: string[] = []
  for (const part of raw.split(',')) {
    const email = normalizeEmail(unwrapQuote(part))
    if (!EMAIL_RE.test(email) || out.includes(email)) continue
    out.push(email)
    if (out.length >= 50) break
  }
  return out
}

/** Trim both sides, then SHA-256 and a constant-time compare. */
export function passphraseMatches(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given.trim().slice(0, 1024)).digest()
  const b = createHash('sha256').update(expected.trim()).digest()
  return timingSafeEqual(a, b)
}

function jwtRef(token: string | undefined): string | null {
  if (!token) return null
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const json = Buffer.from(payload, 'base64url').toString('utf8')
    const body = JSON.parse(json) as { ref?: unknown }
    return typeof body.ref === 'string' ? body.ref.toLowerCase() : null
  } catch {
    return null
  }
}

function mentionsProd(value: string | undefined): boolean {
  return !!value && value.toLowerCase().includes(PROD_SUPABASE_REF)
}

/**
 * The URL the admin client will actually use. Missing, blank, or the production
 * project is refused. New sb_secret_ keys carry no project ref, so this URL is
 * the check that still works when the JWT ref check cannot.
 */
export function runtimeSupabaseAllowed(url: unknown): boolean {
  if (typeof url !== 'string') return false
  const value = url.trim()
  if (!value) return false
  return !mentionsProd(value)
}

/** True only when every required variable is set and none of them point at production. */
export function devQuickLoginEnabled(env: DevQuickLoginEnv): boolean {
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase()
  if (!vercelEnv || vercelEnv === 'production') return false
  if (env.DEV_QUICK_LOGIN_ENABLED !== 'true') return false

  const urls = URL_KEYS.map((key) => env[key]?.trim() ?? '').filter(Boolean)
  if (urls.length === 0 || urls.some((url) => mentionsProd(url))) return false
  if (PROD_HINT_KEYS.some((key) => mentionsProd(env[key]))) return false
  if (JWT_KEYS.some((key) => jwtRef(env[key]) === PROD_SUPABASE_REF)) return false

  // Trim so a trailing newline from the dashboard doesn't turn a real passphrase into a mismatch.
  if ((env.DEV_QUICK_LOGIN_PASSPHRASE ?? '').trim().length < MIN_PASSPHRASE_LENGTH) return false
  if (parseAllowlist(env.DEV_QUICK_LOGIN_EMAILS).length === 0) return false
  return true
}

export function membershipFlags(rows: readonly MemberRow[]): MembershipFlag[] {
  return rows.map((row) => ({ role: row.role ?? null, active: row.active ?? null }))
}

export async function findAuthUserId(
  email: string,
  listPage: (page: number, perPage: number) => Promise<{ users: ReadonlyArray<{ id: string, email?: string | null }>, error?: string }>,
  perPage = AUTH_USER_PAGE_SIZE,
): Promise<string | null> {
  for (let page = 1; page <= 20; page++) {
    const { users, error } = await listPage(page, perPage)
    if (error) throw new Error(error)
    const hit = users.find((user) => user.email?.trim().toLowerCase() === email)
    if (hit) return hit.id
    if (users.length < perPage) return null
  }
  return null
}

/**
 * Rows for this allowlisted email. Prefer the auth user id, because members.email
 * is plain text and may differ in case or be stale. Fall back to an exact
 * lower-cased email match. `_` is never used as a wildcard.
 */
export async function staffRowsForEmail(
  email: string,
  db: {
    byExactEmail: (email: string) => Promise<{ rows: readonly MemberRow[], error?: string }>
    findUserId: (email: string) => Promise<{ id: string | null, error?: string }>
    byUserId: (userId: string) => Promise<{ rows: readonly MemberRow[], error?: string }>
  },
): Promise<{ rows: MemberRow[], error?: string }> {
  const user = await db.findUserId(email)
  if (user.error) return { rows: [], error: user.error }
  if (user.id) {
    const byId = await db.byUserId(user.id)
    if (byId.error) return { rows: [], error: byId.error }
    return { rows: byId.rows.map((row) => ({ ...row, email })) }
  }
  const direct = await db.byExactEmail(email)
  if (direct.error) return { rows: [], error: direct.error }
  return { rows: direct.rows.filter((row) => String(row.email ?? '').trim().toLowerCase() === email) }
}

/** Active owner or admin, and only rows whose email matches exactly after lower-casing. An owner row wins over an admin row. */
export function chosenStaff(rows: readonly MemberRow[], email: string): MemberRow | null {
  const mine = rows.filter((row) => String(row.email ?? '').trim().toLowerCase() === email && row.active === true)
  return mine.find((row) => row.role === 'owner') ?? mine.find((row) => row.role === 'admin') ?? null
}

/**
 * Mint a magic-link token for an allowlisted active owner or admin.
 * The HTTP caller must keep the failure reason in the server log only.
 */
export async function tokenForOwner(
  email: string,
  lookup: (email: string) => Promise<{ rows: readonly MemberRow[], error?: string }>,
  createToken: (email: string) => Promise<{ tokenHash: string } | { error?: string }>,
): Promise<SignInOutcome> {
  const found = await lookup(email)
  if (found.error) return { ok: false, reason: 'members_lookup_failed', error: found.error }
  const mine = found.rows.filter((row) => String(row.email ?? '').trim().toLowerCase() === email)
  if (!chosenStaff(mine, email)) return { ok: false, reason: 'not_active_owner_or_admin', memberships: membershipFlags(mine) }
  const minted = await createToken(email)
  if (!('tokenHash' in minted) || !minted.tokenHash) return { ok: false, reason: 'generate_link_failed', error: 'error' in minted ? minted.error : undefined }
  return { ok: true, tokenHash: minted.tokenHash }
}

function ipKey(ip: string): string {
  const key = ip.trim()
  return key || 'unknown'
}

export function isRateLimited(buckets: FailureBuckets, ip: string, now: number): boolean {
  const bucket = buckets.get(ipKey(ip))
  if (!bucket || now - bucket.windowStart >= FAILURE_WINDOW_MS) return false
  return bucket.failures >= FAILURE_LIMIT
}

export function recordFailure(buckets: FailureBuckets, ip: string, now: number): { delayMs: number } {
  const key = ipKey(ip)
  let bucket = buckets.get(key)
  if (!bucket || now - bucket.windowStart >= FAILURE_WINDOW_MS) {
    bucket = { failures: 0, windowStart: now }
    buckets.set(key, bucket)
  }
  bucket.failures += 1
  if (buckets.size > 2000) {
    for (const [id, value] of buckets) {
      if (now - value.windowStart >= FAILURE_WINDOW_MS) buckets.delete(id)
    }
  }
  return { delayMs: bucket.failures > FAILURE_LIMIT ? LIMITED_DELAY_MS : FAILURE_DELAY_MS }
}

export function clearFailures(buckets: FailureBuckets, ip: string) {
  buckets.delete(ipKey(ip))
}

export function confirmRedirect(tokenHash: string): string | null {
  if (!tokenHash || tokenHash.length > 2000) return null
  return `/confirm?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=/`
}

/** Pad failures out to the same delay so a database lookup is not a faster or slower answer. */
export function remainingDelay(delayMs: number, elapsedMs: number): number {
  if (delayMs <= 0) return 0
  return Math.max(0, delayMs - elapsedMs)
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
}

export function devLoginForm(error = ''): string {
  const alert = error ? `<p class="err" role="alert">${escapeHtml(error)}</p>` : ''
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Dev sign-in</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:380px;margin:12vh auto;padding:0 18px;color:#0f172a}h1{font-size:20px}input,button{width:100%;box-sizing:border-box;font-size:17px;padding:13px;border-radius:12px}input{border:1px solid #d0d5dd;margin:8px 0 12px}button{border:0;background:#1b3a5c;color:#fff;font-weight:700}.err{color:#d92d20;font-weight:600}.m{color:#667085;font-size:14px}</style></head><body>
<h1>Dev sign-in</h1><p class="m">Signs in an allowlisted owner or admin on this dev environment. No email code.</p>
${alert}
<form method="post" action="/dev-login"><label>Email<input name="email" type="email" autocomplete="username" required autofocus></label><label>Passphrase<input name="passphrase" type="password" autocomplete="current-password" required></label><button>Sign in</button></form>
</body></html>`
}

function denied(status: 401 | 429, delayMs: number, failure: FailureReason, email?: string): DevLoginResult {
  return {
    type: 'form',
    status,
    error: FAILURE_MESSAGE,
    delayMs,
    log: { level: 'warn', event: 'denied', failure, ...(email ? { email } : {}) },
  }
}

/**
 * Decide the /dev-login response. Production and any incomplete configuration
 * are `{ type: 'not-found', status: 404 }` and do not call signIn.
 */
export async function handleDevQuickLogin(input: DevLoginInput): Promise<DevLoginResult> {
  const path = input.path.split('?')[0] || '/'
  const bare = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
  if (bare !== '/dev-login') return { type: 'ignore' }
  if (!devQuickLoginEnabled(input.env)) return { type: 'not-found', status: 404 }
  if (!runtimeSupabaseAllowed(input.runtimeSupabaseUrl)) return { type: 'not-found', status: 404 }

  const method = input.method.toUpperCase()
  if (method === 'GET') return { type: 'form', status: 200, error: '', delayMs: 0 }
  if (method !== 'POST') return { type: 'method-not-allowed', status: 405 }

  const email = normalizeEmail(input.body.email ?? '')
  const passphrase = String(input.body.passphrase ?? '')
  // Hash even when the email is not on the list, so those cases take the same path.
  const passOk = passphraseMatches(passphrase, input.env.DEV_QUICK_LOGIN_PASSPHRASE ?? '')
  const emailOk = parseAllowlist(input.env.DEV_QUICK_LOGIN_EMAILS).includes(email)
  const limited = isRateLimited(input.buckets, input.ip, input.now)

  if (limited || !passOk || !emailOk) {
    const { delayMs } = recordFailure(input.buckets, input.ip, input.now)
    const failure: FailureReason = limited
      ? { reason: 'rate_limited' }
      : !passOk
        ? { reason: 'bad_passphrase' }
        : { reason: 'email_not_allowlisted' }
    return denied(limited ? 429 : 401, delayMs, failure, passOk ? email : undefined)
  }

  let outcome: SignInOutcome
  try {
    outcome = await input.signIn(email)
  } catch (err) {
    outcome = { ok: false, reason: 'members_lookup_failed', error: err instanceof Error ? err.message : 'failed' }
  }
  if (!outcome.ok) {
    const { delayMs } = recordFailure(input.buckets, input.ip, input.now)
    const { ok: _ok, ...failure } = outcome
    return {
      type: 'form',
      status: 401,
      error: FAILURE_MESSAGE,
      delayMs,
      log: { level: 'error', event: 'no-token', email, failure },
    }
  }
  const to = confirmRedirect(outcome.tokenHash)
  if (!to) {
    const { delayMs } = recordFailure(input.buckets, input.ip, input.now)
    return {
      type: 'form',
      status: 401,
      error: FAILURE_MESSAGE,
      delayMs,
      log: { level: 'error', event: 'no-token', email, failure: { reason: 'generate_link_failed' } },
    }
  }

  clearFailures(input.buckets, input.ip)
  return { type: 'redirect', status: 303, to, log: { level: 'info', event: 'signed-in', email } }
}
