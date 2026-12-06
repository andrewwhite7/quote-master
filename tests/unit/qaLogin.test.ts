import { describe, expect, it, vi } from 'vitest'
import {
  findAuthUserByEmail,
  productionQaSignIn,
  qaFailureStatus,
  type ProductionQaDeps,
  type QaMembership,
} from '../../server/utils/qaLogin'

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const EMAIL = 'qa@example.com'

function ownerRow(over: Partial<QaMembership> = {}): QaMembership {
  return { org_id: ORG, role: 'owner', active: true, user_id: USER, email: EMAIL, ...over }
}

function setup(over: Partial<ProductionQaDeps> & { email?: string, orgId?: string } = {}) {
  const mint = vi.fn(async () => ({ tokenHash: 'token-hash' }))
  const org = vi.fn(async () => ({ qaSandbox: true }))
  const authUser = vi.fn(async () => ({ user: { id: USER, email: 'QA@Example.com' } }))
  const memberships = vi.fn(async () => ({ rows: [ownerRow()] }))
  const deps: ProductionQaDeps = {
    org: over.org ?? org,
    authUser: over.authUser ?? authUser,
    memberships: over.memberships ?? memberships,
    mint: over.mint ?? mint,
  }
  return {
    mint: deps.mint as ReturnType<typeof vi.fn>,
    org: deps.org as ReturnType<typeof vi.fn>,
    authUser: deps.authUser as ReturnType<typeof vi.fn>,
    memberships: deps.memberships as ReturnType<typeof vi.fn>,
    run: () => productionQaSignIn({
      email: over.email ?? EMAIL,
      orgId: 'orgId' in over ? over.orgId : ORG,
      deps,
    }),
  }
}

describe('production QA sign-in', () => {
  it('refuses when QA_LOGIN_ORG_ID is missing or not a UUID, and does not mint', async () => {
    for (const orgId of [undefined, '', '   ', 'not-a-uuid', '11111111-1111-4111-8111-11111111111']) {
      const { run, mint, org, authUser, memberships } = setup({ orgId })
      const result = await run()
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.reason).toBe(orgId?.trim() ? 'invalid_org_id' : 'missing_org_id')
        expect(qaFailureStatus(result.reason)).toBe(403)
      }
      expect(mint).not.toHaveBeenCalled()
      expect(org).not.toHaveBeenCalled()
      expect(authUser).not.toHaveBeenCalled()
      expect(memberships).not.toHaveBeenCalled()
    }
  })

  it('refuses a membership for a different company', async () => {
    const { run, mint, memberships } = setup({
      memberships: vi.fn(async () => ({ rows: [ownerRow({ org_id: OTHER })] })),
    })
    const result = await run()
    expect(result).toMatchObject({ ok: false, reason: 'wrong_org' })
    if (!result.ok) expect(qaFailureStatus(result.reason)).toBe(403)
    expect(memberships).toHaveBeenCalledWith(USER)
    expect(mint).not.toHaveBeenCalled()
  })

  it('refuses when the configured company is not a QA sandbox', async () => {
    const { run, mint, authUser } = setup({
      org: vi.fn(async () => ({ qaSandbox: false })),
    })
    const result = await run()
    expect(result).toMatchObject({ ok: false, reason: 'org_not_qa_sandbox' })
    if (!result.ok) expect(qaFailureStatus(result.reason)).toBe(403)
    expect(authUser).not.toHaveBeenCalled()
    expect(mint).not.toHaveBeenCalled()
  })

  it('refuses an extra membership', async () => {
    const { run, mint } = setup({
      memberships: vi.fn(async () => ({
        rows: [ownerRow(), ownerRow({ org_id: OTHER })],
      })),
    })
    const result = await run()
    expect(result).toMatchObject({ ok: false, reason: 'not_only_membership' })
    if (!result.ok) expect(qaFailureStatus(result.reason)).toBe(403)
    expect(mint).not.toHaveBeenCalled()
  })

  it('refuses a member row whose email differs from the auth user', async () => {
    const { run, mint, memberships } = setup({
      memberships: vi.fn(async () => ({ rows: [ownerRow({ email: 'other@example.com' })] })),
    })
    const result = await run()
    expect(result).toMatchObject({ ok: false, reason: 'email_mismatch' })
    if (!result.ok) expect(qaFailureStatus(result.reason)).toBe(403)
    expect(memberships).toHaveBeenCalledWith(USER)
    expect(mint).not.toHaveBeenCalled()
  })

  it('mints only after the auth user is the active owner of that one QA company', async () => {
    const { run, mint, org, authUser, memberships } = setup()
    const result = await run()
    expect(result).toEqual({ ok: true, tokenHash: 'token-hash' })
    expect(org).toHaveBeenCalledWith(ORG)
    expect(authUser).toHaveBeenCalledWith(EMAIL)
    expect(memberships).toHaveBeenCalledWith(USER)
    expect(mint).toHaveBeenCalledTimes(1)
    expect(mint).toHaveBeenCalledWith('QA@Example.com')
  })

  it('refuses a database error and does not mint', async () => {
    const cases = [
      setup({ org: vi.fn(async () => ({ qaSandbox: false, error: 'org read failed' })) }),
      setup({ org: vi.fn(async () => { throw new Error('org timeout') }) }),
      setup({ authUser: vi.fn(async () => ({ user: null, error: 'auth read failed' })) }),
      setup({ authUser: vi.fn(async () => { throw new Error('auth timeout') }) }),
      setup({ memberships: vi.fn(async () => ({ rows: [ownerRow()], error: 'members read failed' })) }),
      setup({ memberships: vi.fn(async () => { throw new Error('members timeout') }) }),
    ]
    for (const { run, mint } of cases) {
      const result = await run()
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.reason).toMatch(/_failed$/)
        expect(qaFailureStatus(result.reason)).toBe(403)
      }
      expect(mint).not.toHaveBeenCalled()
    }
  })
})

describe('auth user lookup', () => {
  it('returns the auth user id for an exact email match', async () => {
    const found = await findAuthUserByEmail(EMAIL, async (page) => {
      if (page === 1) return { users: [{ id: 'someone', email: 'other@example.com' }], done: false }
      return { users: [{ id: USER, email: 'QA@Example.com' }], done: true }
    })
    expect(found).toEqual({ user: { id: USER, email: 'QA@Example.com' } })
  })

  it('returns an error when the auth search fails or does not finish', async () => {
    const failed = await findAuthUserByEmail(EMAIL, async () => ({ users: [], done: true, error: 'db down' }))
    expect(failed.user).toBeNull()
    expect(failed.error).toBe('db down')

    const unfinished = await findAuthUserByEmail(EMAIL, async () => ({
      users: [{ id: USER, email: EMAIL }],
      done: false,
    }))
    expect(unfinished.user).toBeNull()
    expect(unfinished.error).toBeTruthy()
  })
})
