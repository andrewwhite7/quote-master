import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import type { H3Event } from 'h3'
import {
  devLoginForm,
  devQuickLoginEnabled,
  findAuthUserId,
  handleDevQuickLogin,
  remainingDelay,
  runtimeSupabaseAllowed,
  tokenForOwner,
  type FailureBuckets,
  type MemberRow,
} from '../utils/devQuickLogin'

// Dev sign-in for allowlisted owners on Preview and Development only.
// Same shape as /qa-login: a passphrase form, then a one-time magic-link
// token handed to /confirm. No email is sent.
//
//   GET  /dev-login   email + passphrase form
//   POST /dev-login   passphrase and allowlisted owner → /confirm
//
// The page is a real 404 unless every gate passes. A missing variable is 404.
// Env (Vercel Preview and Development only — never Production):
//   DEV_QUICK_LOGIN_ENABLED     "true" to turn on. Anything else = 404.
//   DEV_QUICK_LOGIN_PASSPHRASE  the passphrase (24+ characters)
//   DEV_QUICK_LOGIN_EMAILS      comma-separated owner emails
// VERCEL_ENV must be set and must not be "production". SUPABASE_URL must be
// set and must not be the production project.

const buckets: FailureBuckets = new Map()
// A stuck database must not hold the request open. Long enough for a normal
// dev-project round trip; failures still use the same message as a bad guess.
const SIGN_IN_BUDGET_MS = 5000

function notFound(event: H3Event) {
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
  setHeader(event, 'Referrer-Policy', 'no-referrer')
  setHeader(event, 'Content-Type', 'text/plain; charset=utf-8')
  setResponseStatus(event, 404, 'Not found')
  return 'Not found'
}

/** The URL adminClient() will connect with. Not the same string as process.env.SUPABASE_URL. */
function resolvedSupabaseUrl(): unknown {
  const pub = useRuntimeConfig().public as { supabase?: { url?: unknown } }
  return pub.supabase?.url
}

function fields(body: unknown): { email: string, passphrase: string } {
  if (typeof body === 'string') {
    const params = new URLSearchParams(body)
    return { email: params.get('email') ?? '', passphrase: params.get('passphrase') ?? '' }
  }
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>
    return { email: String(record.email ?? ''), passphrase: String(record.passphrase ?? '') }
  }
  return { email: '', passphrase: '' }
}

async function signInOwner(email: string): Promise<string | null> {
  // Refuse before adminClient() caches a client. A missing URL fails closed.
  if (!runtimeSupabaseAllowed(resolvedSupabaseUrl())) return null
  try {
    return await Promise.race([
      tokenForOwner(
        email,
        async (addr) => {
          const db = adminClient()
          // Exact email first. `_` is a wildcard in ilike, so that is not used.
          const direct = await db.from('members').select('role, active, email').eq('email', addr)
          if (direct.error) return { rows: [], error: direct.error.message }
          const directRows = (direct.data ?? []) as MemberRow[]
          if (directRows.length > 0) return { rows: directRows }
          // members.email can differ in case from auth.users. The auth email is the allowlist key.
          let userId: string | null
          try {
            userId = await findAuthUserId(addr, async (page) => {
              const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 })
              if (error) return { users: [], error: error.message }
              return { users: data.users.map((user) => ({ id: user.id, email: user.email })) }
            })
          } catch (err) {
            return { rows: [], error: err instanceof Error ? err.message : 'lookup failed' }
          }
          if (!userId) return { rows: [] }
          const byUser = await db.from('members').select('role, active, email').eq('user_id', userId)
          if (byUser.error) return { rows: [], error: byUser.error.message }
          return { rows: ((byUser.data ?? []) as MemberRow[]).map((row) => ({ ...row, email: addr })) }
        },
        async (addr) => {
          const db = adminClient()
          const { data, error } = await db.auth.admin.generateLink({ type: 'magiclink', email: addr })
          const tokenHash = data?.properties?.hashed_token
          if (error || !tokenHash) {
            console.error('[dev-login] could not make a sign-in token', { email: addr, message: error?.message })
            return null
          }
          return tokenHash
        },
      ),
      sleep(SIGN_IN_BUDGET_MS).then(() => null),
    ])
  } catch (err) {
    console.error('[dev-login] sign-in error', { email, message: err instanceof Error ? err.message : 'failed' })
    return null
  }
}

export default defineEventHandler(async (event) => {
  // 404 before reading the body. Production, a missing variable, and the
  // production Supabase project never get past this. The URL checked here is
  // the one adminClient() uses, which can be baked in at build time.
  const runtimeSupabaseUrl = resolvedSupabaseUrl()
  if (!devQuickLoginEnabled(process.env) || !runtimeSupabaseAllowed(runtimeSupabaseUrl)) return notFound(event)

  const method = event.method || 'GET'
  let body = { email: '', passphrase: '' }
  if (method === 'POST') {
    try {
      body = fields(await readBody(event))
    } catch {
      // A malformed body is the same as empty fields: the generic failure page.
      body = { email: '', passphrase: '' }
    }
  }
  const started = Date.now()
  const info = clientInfo(event)
  const result = await handleDevQuickLogin({
    path: event.path || '',
    method,
    env: process.env,
    body,
    ip: info.ip,
    now: started,
    buckets,
    runtimeSupabaseUrl,
    signIn: signInOwner,
  })

  // The handler is mounted on /dev-login only. Anything that isn't the enabled
  // page — production, a missing variable, the production Supabase project —
  // is a 404. Do not fall through to the app shell.
  if (result.type === 'ignore' || result.type === 'not-found') return notFound(event)

  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
  setHeader(event, 'Referrer-Policy', 'no-referrer')

  if (result.type === 'method-not-allowed') {
    throw createError({ statusCode: result.status, statusMessage: 'Method not allowed' })
  }

  if (result.type === 'redirect') {
    console.info('[dev-login] signed in', { email: result.log.email, ip: info.ip })
    return sendRedirect(event, result.to, result.status)
  }

  if (result.log?.event === 'denied') console.warn('[dev-login] denied', { ip: info.ip })
  else if (result.log?.event === 'no-token') console.error('[dev-login] could not sign in', { email: result.log.email, ip: info.ip })

  const wait = remainingDelay(result.delayMs, Date.now() - started)
  if (wait > 0) await sleep(wait)
  setHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  setResponseStatus(event, result.status)
  return devLoginForm(result.error)
})
