// Production lock for /qa-login. Preview, development, and local do not use this.
// The middleware only mints a token after productionQaSignIn returns ok.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const AUTH_USER_PAGE_SIZE = 200
export const AUTH_USER_MAX_PAGES = 50

export interface AuthUserRecord {
  id: string
  email?: string | null
}

export interface AuthUserPage {
  users: AuthUserRecord[]
  /** True when this page is the last one. */
  done: boolean
  error?: string
}

export interface QaMembership {
  org_id?: string | null
  role?: string | null
  active?: boolean | null
  user_id?: string | null
  email?: string | null
}

export type QaRole = 'owner' | 'tech'

/** `?role=technician` (or `tech`) picks the tech sign-in. Anything else is the owner. */
export function parseQaRole(raw: unknown): QaRole {
  const v = String(Array.isArray(raw) ? raw[0] : raw ?? '').trim().toLowerCase()
  return v === 'technician' || v === 'tech' ? 'tech' : 'owner'
}

/**
 * The tech member's email. QA_LOGIN_TECH_EMAIL wins when set. Otherwise it is
 * the owner's address with +tech added to the local part, so nothing is stored
 * in the repo.
 */
export function qaTechEmail(ownerEmail: string, override?: string): string {
  const own = (override ?? '').trim().toLowerCase()
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(own)) return own
  const [local = '', domain = ''] = ownerEmail.trim().toLowerCase().split('@')
  return `${local.split('+')[0]}+tech@${domain}`
}

/** True when the tech address is the owner's (case-insensitive). The tech path must refuse then, or it would demote the owner. */
export function techEmailIsOwner(ownerEmail: string, techEmail: string): boolean {
  return ownerEmail.trim().toLowerCase() === techEmail.trim().toLowerCase()
}

export interface ProductionQaDeps {
  /** Tech sign-in only: create the tech user and member inside orgId if missing. Runs after the org check. */
  ensureTech?: (orgId: string, email: string) => Promise<{ error?: string }>
  org: (orgId: string) => Promise<{ qaSandbox: boolean, error?: string }>
  authUser: (email: string) => Promise<{ user: { id: string, email: string } | null, error?: string }>
  memberships: (userId: string) => Promise<{ rows: QaMembership[], error?: string }>
  mint: (authEmail: string) => Promise<{ tokenHash?: string, error?: string }>
}

export type QaFailureReason =
  | 'missing_org_id'
  | 'invalid_org_id'
  | 'org_lookup_failed'
  | 'org_not_qa_sandbox'
  | 'auth_lookup_failed'
  | 'auth_user_missing'
  | 'members_lookup_failed'
  | 'not_only_membership'
  | 'email_mismatch'
  | 'wrong_org'
  | 'not_active_owner'
  | 'not_active_tech'
  | 'tech_setup_failed'
  | 'tech_email_is_owner'
  | 'mint_failed'

export type QaSignInResult =
  | { ok: true, tokenHash: string }
  | { ok: false, reason: QaFailureReason, error?: string }

/** Database and setup failures are 403. Only a failed token mint is 500. */
export function qaFailureStatus(reason: QaFailureReason): 403 | 500 {
  return reason === 'mint_failed' ? 500 : 403
}

function failure(reason: QaFailureReason, error?: string): QaSignInResult {
  const message = error?.trim()
  return message ? { ok: false, reason, error: message.slice(0, 200) } : { ok: false, reason }
}

function thrown(err: unknown, fallback: string) {
  return (err instanceof Error ? err.message : fallback).slice(0, 200)
}

/**
 * Find the auth user for an email by paging the admin user list.
 * A database error or a search that stops early returns an error and no user,
 * so the caller does not mint a token for a guess.
 */
export async function findAuthUserByEmail(
  email: string,
  listPage: (page: number) => Promise<AuthUserPage>,
): Promise<{ user: { id: string, email: string } | null, error?: string }> {
  const want = email.trim().toLowerCase()
  if (!want) return { user: null, error: 'missing email' }
  const found: Array<{ id: string, email: string }> = []
  try {
    for (let page = 1; page <= AUTH_USER_MAX_PAGES; page++) {
      const res = await listPage(page)
      if (res.error) return { user: null, error: res.error.slice(0, 200) }
      for (const user of res.users) {
        const userEmail = (user.email ?? '').trim()
        if (!user.id || userEmail.toLowerCase() !== want) continue
        if (!found.some((hit) => hit.id === user.id)) found.push({ id: user.id, email: userEmail })
      }
      if (found.length > 1) return { user: null, error: 'more than one auth user for this email' }
      if (res.done) return { user: found[0] ?? null }
    }
  } catch (err) {
    return { user: null, error: thrown(err, 'auth user lookup failed') }
  }
  return { user: null, error: 'auth user search did not finish' }
}

/**
 * Production only. Checks the configured company and the auth user's single
 * membership before minting. Any failed check returns ok: false and does not
 * call mint.
 */
export async function productionQaSignIn(input: {
  email: string
  orgId: string | undefined
  role?: QaRole
  /** The owner QA email. On the tech path, a tech email equal to it is refused before anything runs. */
  ownerEmail?: string
  deps: ProductionQaDeps
}): Promise<QaSignInResult> {
  const role: QaRole = input.role ?? 'owner'
  if (role === 'tech' && input.ownerEmail && techEmailIsOwner(input.ownerEmail, input.email)) {
    return failure('tech_email_is_owner', 'QA_LOGIN_TECH_EMAIL is the owner QA email')
  }
  const orgId = (input.orgId ?? '').trim()
  if (!orgId) return failure('missing_org_id')
  if (!UUID.test(orgId)) return failure('invalid_org_id')

  let sandbox = false
  try {
    const org = await input.deps.org(orgId)
    if (org.error) return failure('org_lookup_failed', org.error)
    sandbox = org.qaSandbox === true
  } catch (err) {
    return failure('org_lookup_failed', thrown(err, 'org lookup failed'))
  }
  if (!sandbox) return failure('org_not_qa_sandbox')

  if (role === 'tech') {
    if (!input.deps.ensureTech) return failure('tech_setup_failed', 'no tech setup available')
    try {
      const made = await input.deps.ensureTech(orgId, input.email)
      if (made.error) return failure('tech_setup_failed', made.error)
    } catch (err) {
      return failure('tech_setup_failed', thrown(err, 'tech setup failed'))
    }
  }

  let user: { id: string, email: string }
  try {
    const found = await input.deps.authUser(input.email)
    if (found.error) return failure('auth_lookup_failed', found.error)
    const authEmail = found.user?.email?.trim() ?? ''
    if (!found.user?.id || !authEmail) return failure('auth_user_missing')
    if (authEmail.toLowerCase() !== input.email.trim().toLowerCase()) return failure('email_mismatch')
    user = { id: found.user.id, email: authEmail }
  } catch (err) {
    return failure('auth_lookup_failed', thrown(err, 'auth user lookup failed'))
  }

  let rows: QaMembership[]
  try {
    const found = await input.deps.memberships(user.id)
    if (found.error) return failure('members_lookup_failed', found.error)
    rows = found.rows
  } catch (err) {
    return failure('members_lookup_failed', thrown(err, 'membership lookup failed'))
  }

  // The user's only membership, and it has to match both the auth user id and
  // that user's email. Any other row is a refusal.
  if (rows.length !== 1) return failure('not_only_membership')
  const row = rows[0]!
  const memberEmail = (row.email ?? '').trim().toLowerCase()
  const memberUserId = (row.user_id ?? '').trim().toLowerCase()
  if (memberEmail !== user.email.toLowerCase() || memberUserId !== user.id.toLowerCase()) {
    return failure('email_mismatch')
  }
  if ((row.org_id ?? '').trim().toLowerCase() !== orgId.toLowerCase()) return failure('wrong_org')
  if (row.active !== true || row.role !== role) return failure(role === 'tech' ? 'not_active_tech' : 'not_active_owner')

  try {
    const minted = await input.deps.mint(user.email)
    if (minted.error || !minted.tokenHash) return failure('mint_failed', minted.error)
    return { ok: true, tokenHash: minted.tokenHash }
  } catch (err) {
    return failure('mint_failed', thrown(err, 'token mint failed'))
  }
}
