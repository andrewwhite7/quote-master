import process from 'node:process'
import { createHash, timingSafeEqual } from 'node:crypto'
import { AUTH_USER_PAGE_SIZE, findAuthUserByEmail, productionQaSignIn, qaFailureStatus } from '../utils/qaLogin'

// QA sign-in, for the QA tester only. Off unless QA_LOGIN_ENABLED=true. When
// off it does nothing at all: /qa-login is handled like any unknown address.
//
//   GET  /qa-login   a one-field form (the QA passphrase)
//   POST /qa-login   passphrase right → a one-time sign-in token for the QA
//                    account, handed to /confirm, the same screen Google
//                    sign-in finishes on. The session is a normal Supabase one.
//
// It can only ever sign in one account: QA_LOGIN_EMAIL, and only while that
// account is an owner on the QA test company (qa_sandbox) and on no other
// company. Real users' sign-in is untouched: no password provider, no
// Supabase setting changed, nothing in the app's screens links here.
//
// On production (VERCEL_ENV === 'production') the account is resolved from
// auth by user id, and its only membership must be an active owner of the
// company in QA_LOGIN_ORG_ID, which must itself be qa_sandbox. A missing or
// invalid id, any other membership, or any database error is 403, and no
// token is minted. Preview, development, and local keep the check below.
//
// Env (Vercel):
//   QA_LOGIN_ENABLED  "true" to turn on. Anything else = route doesn't exist.
//   QA_LOGIN_SECRET   the passphrase (24+ characters)
//   QA_LOGIN_EMAIL    the QA account's email
//   QA_LOGIN_ORG_ID   production only: that QA company's id
const enabled = () => process.env.QA_LOGIN_ENABLED === 'true'
  && (process.env.QA_LOGIN_SECRET ?? '').length >= 24
  && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.QA_LOGIN_EMAIL ?? '')

const digest = (s: string) => createHash('sha256').update(s).digest()
const secretOk = (given: string) => timingSafeEqual(digest(given), digest(process.env.QA_LOGIN_SECRET!))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const form = (error = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>QA sign-in</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:380px;margin:12vh auto;padding:0 18px;color:#0f172a}h1{font-size:20px}input,button{width:100%;box-sizing:border-box;font-size:17px;padding:13px;border-radius:12px}input{border:1px solid #d0d5dd;margin:8px 0 12px}button{border:0;background:#1b3a5c;color:#fff;font-weight:700}.err{color:#d92d20;font-weight:600}.m{color:#667085;font-size:14px}</style></head><body>
<h1>QA sign-in</h1><p class="m">Signs in to the QA test company only.</p>
${error ? `<p class="err" role="alert">${error}</p>` : ''}
<form method="post" action="/qa-login"><label>QA passphrase<input name="key" type="password" autocomplete="current-password" required autofocus></label><button>Sign in as QA</button></form>
</body></html>`

export default defineEventHandler(async (event) => {
  if (event.path.split('?')[0] !== '/qa-login' || !enabled()) return // not ours: carry on as normal
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
  setHeader(event, 'Referrer-Policy', 'no-referrer')
  setHeader(event, 'Content-Type', 'text/html; charset=utf-8')

  if (event.method === 'GET') return form()
  if (event.method !== 'POST') throw createError({ statusCode: 405, statusMessage: 'Method not allowed' })

  const body = await readBody<{ key?: string } | string>(event)
  const key = typeof body === 'string' ? new URLSearchParams(body).get('key') ?? '' : String(body?.key ?? '')
  const { ip } = clientInfo(event)
  if (!key || !secretOk(key)) {
    console.warn('[qa-login] wrong passphrase', { ip })
    await sleep(1500) // slow down guessing
    setResponseStatus(event, 401)
    return form('Wrong passphrase.')
  }

  // Only the QA account, and only while it belongs to the QA company alone.
  const email = process.env.QA_LOGIN_EMAIL!.trim().toLowerCase()
  const db = adminClient()
  if (process.env.VERCEL_ENV === 'production') {
    const result = await productionQaSignIn({
      email,
      orgId: process.env.QA_LOGIN_ORG_ID,
      deps: {
        org: async (orgId) => {
          const { data, error } = await db.from('organizations').select('qa_sandbox').eq('id', orgId).maybeSingle()
          if (error) return { qaSandbox: false, error: error.message }
          return { qaSandbox: data?.qa_sandbox === true }
        },
        authUser: async (addr) => {
          const found = await findAuthUserByEmail(addr, async (page) => {
            const { data, error } = await db.auth.admin.listUsers({ page, perPage: AUTH_USER_PAGE_SIZE })
            if (error) return { users: [], done: true, error: error.message }
            const users = data?.users ?? []
            return {
              users: users.map((user) => ({ id: user.id, email: user.email ?? null })),
              done: users.length < AUTH_USER_PAGE_SIZE,
            }
          })
          if (found.error) return { user: null, error: found.error }
          return { user: found.user }
        },
        memberships: async (userId) => {
          const { data, error } = await db.from('members').select('org_id, role, active, user_id, email').eq('user_id', userId)
          if (error) return { rows: [], error: error.message }
          return { rows: data ?? [] }
        },
        mint: async (authEmail) => {
          const { data, error } = await db.auth.admin.generateLink({ type: 'magiclink', email: authEmail })
          const tokenHash = data?.properties?.hashed_token
          if (error || !tokenHash) return { error: error?.message }
          return { tokenHash }
        },
      },
    })
    if (!result.ok) {
      const status = qaFailureStatus(result.reason)
      console.error('[qa-login] refused', { email, reason: result.reason, ...(result.error ? { error: result.error } : {}) })
      setResponseStatus(event, status)
      return form(status === 500
        ? 'Sign-in token failed. Try again.'
        : 'The QA account isn’t set up. Ask Kiro to run the QA setup script.')
    }
    console.info('[qa-login] signed in QA account', { email, ip })
    return sendRedirect(event, `/confirm?token_hash=${encodeURIComponent(result.tokenHash)}&type=magiclink&next=/`, 303)
  }

  const { data: rows } = await db.from('members').select('org_id, role, active, user_id, organizations(qa_sandbox)').eq('email', email)
  const ms = (rows ?? []) as unknown as Array<{ org_id: string, role: string, active: boolean, user_id: string, organizations: { qa_sandbox: boolean } | null }>
  const safe = ms.length > 0
    && ms.every((m) => m.organizations?.qa_sandbox === true)
    && ms.some((m) => m.active && m.role === 'owner')
  if (!safe) {
    console.error('[qa-login] refused: QA account is missing or on a non-QA company', { email, memberships: ms.length })
    setResponseStatus(event, 403)
    return form('The QA account isn’t set up. Ask Kiro to run the QA setup script.')
  }

  // A magic-link token made on the server (Supabase sends no email for this).
  const { data, error } = await db.auth.admin.generateLink({ type: 'magiclink', email })
  const tokenHash = data?.properties?.hashed_token
  if (error || !tokenHash) {
    console.error('[qa-login] could not make a sign-in token', error?.message)
    setResponseStatus(event, 500)
    return form('Sign-in token failed. Try again.')
  }
  console.info('[qa-login] signed in QA account', { email, ip })
  return sendRedirect(event, `/confirm?token_hash=${encodeURIComponent(tokenHash)}&type=magiclink&next=/`, 303)
})
