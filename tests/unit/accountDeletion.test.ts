import { describe, expect, it, vi } from 'vitest'
import {
  PROTECTED_ACCOUNT_MESSAGE,
  PROTECTED_COMPANY_IDS,
  confirmDeletion,
  deletionGuard,
  executeAccountDeletion,
  isProtectedCompany,
  planAccountDeletion,
  type AccountCompany,
  type AccountDb,
} from '../../server/utils/accountDeletion'

const TRUE_SAFE = PROTECTED_COMPANY_IDS[0]
const PROD_QA = PROTECTED_COMPANY_IDS[1]
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CALLER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const STRANGER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

function company(over: Partial<AccountCompany> = {}): AccountCompany {
  return { orgId: ORG, name: 'Northwind Doors', role: 'owner', others: [], ...over }
}

function harness(memberships: () => Promise<AccountCompany[]> | AccountCompany[]) {
  const calls: string[] = []
  const db: AccountDb = {
    memberships: async () => memberships(),
    removeFiles: async (orgId) => { calls.push(`files:${orgId}`) },
    deleteOrganization: async (orgId) => { calls.push(`org:${orgId}`) },
    deleteMembership: async (orgId, userId) => { calls.push(`member:${orgId}:${userId}`) },
    deleteAuthUser: async (userId) => { calls.push(`user:${userId}`) },
  }
  return { db, calls }
}

describe('deletion guard', () => {
  it('refuses TrueSafe and Prod QA, including a different letter case', () => {
    for (const id of [TRUE_SAFE, PROD_QA, TRUE_SAFE.toUpperCase(), `  ${PROD_QA}  `]) {
      expect(isProtectedCompany(id)).toBe(true)
      expect(deletionGuard(id)).toEqual({ allowed: false, status: 403, message: PROTECTED_ACCOUNT_MESSAGE })
    }
  })

  it('allows a company that only looks similar', () => {
    const near = '71ff3f4e-dd7f-4902-bcfa-72bc55c94b98'
    expect(isProtectedCompany(near)).toBe(false)
    expect(deletionGuard(ORG).allowed).toBe(true)
    expect(deletionGuard(near).allowed).toBe(true)
  })

  it('refuses the whole account when any membership is protected, and deletes nothing', async () => {
    const { db, calls } = harness(() => [
      company({ orgId: OTHER, name: 'Side Job', others: [] }),
      company({ orgId: TRUE_SAFE, name: 'Real company', role: 'tech', others: [{ role: 'owner' }] }),
    ])
    const plan = planAccountDeletion(await db.memberships(CALLER))
    expect(plan).toEqual({ ok: false, status: 403, message: PROTECTED_ACCOUNT_MESSAGE })
    expect(plan).not.toHaveProperty('deleteCompanies')

    const result = await executeAccountDeletion(db, CALLER, { confirm: 'DELETE', companyNames: ['Side Job'], userId: STRANGER })
    expect(result).toEqual({ ok: false, status: 403, message: PROTECTED_ACCOUNT_MESSAGE })
    expect(calls).toEqual([])
  })

  it('refuses Prod QA even for the last member', () => {
    const plan = planAccountDeletion([company({ orgId: PROD_QA, others: [] })])
    expect(plan.ok).toBe(false)
    if (!plan.ok) expect(plan.status).toBe(403)
  })
})

describe('sole-owner rules', () => {
  it('blocks the only owner when other people are still on the company', () => {
    const plan = planAccountDeletion([company({ others: [{ role: 'tech' }] })])
    expect(plan.ok).toBe(false)
    if (!plan.ok) {
      expect(plan.status).toBe(409)
      expect(plan.message).toContain('Northwind Doors')
      expect(plan.message).toContain('Make a teammate an Admin on the Team page first')
    }
  })

  it('blocks the only admin the same way', () => {
    const plan = planAccountDeletion([company({ role: 'admin', name: 'Oak Doors', others: [{ role: 'tech' }, { role: 'tech' }] })])
    expect(plan.ok).toBe(false)
    if (!plan.ok) expect(plan.message).toContain('Make a teammate an Admin on the Team page first')
  })

  it('blocks when one of several companies would be left without an owner, and deletes nothing', async () => {
    const rows = [
      company({ orgId: ORG, name: 'Northwind Doors', others: [] }),
      company({ orgId: OTHER, name: 'Oak Doors', others: [{ role: 'tech' }] }),
    ]
    const plan = planAccountDeletion(rows)
    expect(plan.ok).toBe(false)
    if (!plan.ok) {
      expect(plan.message).toContain('Oak Doors')
      expect(plan.message).not.toContain('Northwind')
    }
    const { db, calls } = harness(() => rows)
    const result = await executeAccountDeletion(db, CALLER, { confirm: 'DELETE', companyNames: ['Northwind Doors'] })
    expect(result.ok).toBe(false)
    expect(calls).toEqual([])
  })

  it('lets an owner leave when another owner or admin remains', () => {
    for (const other of ['owner', 'admin'] as const) {
      const plan = planAccountDeletion([company({ others: [{ role: other }, { role: 'tech' }] })])
      expect(plan).toEqual({
        ok: true,
        deleteCompanies: [],
        leaveCompanies: [{ orgId: ORG, name: 'Northwind Doors' }],
      })
    }
  })

  it('deletes the company when they are the last member, including a tech', () => {
    const plan = planAccountDeletion([company({ role: 'tech', others: [] })])
    expect(plan).toEqual({
      ok: true,
      deleteCompanies: [{ orgId: ORG, name: 'Northwind Doors' }],
      leaveCompanies: [],
    })
  })

  it('deletes a company they alone belong to and only leaves the other', () => {
    const plan = planAccountDeletion([
      company({ orgId: ORG, name: 'Northwind Doors', others: [] }),
      company({ orgId: OTHER, name: 'Oak Doors', role: 'tech', others: [{ role: 'owner' }] }),
    ])
    expect(plan).toEqual({
      ok: true,
      deleteCompanies: [{ orgId: ORG, name: 'Northwind Doors' }],
      leaveCompanies: [{ orgId: OTHER, name: 'Oak Doors' }],
    })
  })

  it('does not add a second period when the company name already ends with one', () => {
    const plan = planAccountDeletion([company({ name: 'Example Garage Doors Co.', others: [{ role: 'tech' }] })])
    expect(plan.ok).toBe(false)
    if (!plan.ok) {
      expect(plan.message).toContain("You're the only owner of Example Garage Doors Co. Make")
      expect(plan.message).not.toContain('Co..')
    }
  })

  it('names every company that still needs an owner', () => {
    const plan = planAccountDeletion([
      company({ name: 'Northwind Doors', others: [{ role: 'tech' }] }),
      company({ orgId: OTHER, name: 'Oak Doors', role: 'admin', others: [{ role: 'tech' }] }),
    ])
    expect(plan.ok).toBe(false)
    if (!plan.ok) {
      expect(plan.message).toContain('Northwind Doors and Oak Doors')
      expect(plan.message).toContain('each company')
    }
  })
})

describe('confirm and execute', () => {
  it('requires DELETE and the company name before a company is removed', async () => {
    const rows = [company()]
    const plan = planAccountDeletion(rows)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(confirmDeletion(plan, { confirm: 'delete', companyNames: ['Northwind Doors'] }).ok).toBe(true)
    expect(confirmDeletion(plan, { confirm: '  DeLeTe  ', companyNames: ['Northwind Doors'] }).ok).toBe(true)
    expect(confirmDeletion(plan, { confirm: 'DELET', companyNames: ['Northwind Doors'] }).ok).toBe(false)
    expect(confirmDeletion(plan, { confirm: 'DELETE', companyNames: ['Oak Doors'] }).ok).toBe(false)
    expect(confirmDeletion(plan, { confirm: '  DELETE  ', companyNames: ['  northwind doors  '] }).ok).toBe(true)

    const { db, calls } = harness(() => rows)
    const refused = await executeAccountDeletion(db, CALLER, { confirm: 'DELETE' })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.status).toBe(400)
    expect(calls).toEqual([])

    const done = await executeAccountDeletion(db, CALLER, {
      confirm: 'DELETE',
      companyNames: ['northwind doors'],
      userId: STRANGER,
    })
    expect(done).toEqual({ ok: true })
    expect(calls).toEqual([`org:${ORG}`, `user:${CALLER}`, `files:${ORG}`])
    expect(calls.join(' ')).not.toContain(STRANGER)
  })

  it('removes only the membership when the company stays', async () => {
    const rows = [company({ role: 'tech', others: [{ role: 'owner' }] })]
    const { db, calls } = harness(() => rows)
    const plan = planAccountDeletion(rows)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(confirmDeletion(plan, { confirm: 'DELETE' }).ok).toBe(true)
    const done = await executeAccountDeletion(db, CALLER, { confirm: 'DELETE' })
    expect(done).toEqual({ ok: true })
    expect(calls).toEqual([`member:${ORG}:${CALLER}`, `user:${CALLER}`])
  })

  it('stops when the team changes after the confirm is checked', async () => {
    const reads = vi.fn()
      .mockResolvedValueOnce([company()])
      .mockResolvedValueOnce([company({ others: [{ role: 'tech' }] })])
    const { db, calls } = harness(() => reads())
    const result = await executeAccountDeletion(db, CALLER, { confirm: 'DELETE', companyNames: ['Northwind Doors'] })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(409)
    expect(calls).toEqual([])
  })

  it('deletes an account that is not on a team', async () => {
    const { db, calls } = harness(() => [])
    const done = await executeAccountDeletion(db, CALLER, { confirm: 'DELETE' })
    expect(done).toEqual({ ok: true })
    expect(calls).toEqual([`user:${CALLER}`])
  })

  it('does not remove files when the company row cannot be deleted', async () => {
    const calls: string[] = []
    const db: AccountDb = {
      memberships: async () => [company()],
      removeFiles: async (orgId) => { calls.push(`files:${orgId}`) },
      deleteOrganization: async () => { calls.push('org'); throw new Error('database') },
      deleteMembership: async () => { calls.push('member') },
      deleteAuthUser: async () => { calls.push('user') },
    }
    await expect(executeAccountDeletion(db, CALLER, { confirm: 'delete', companyNames: ['Northwind Doors'] })).rejects.toThrow('database')
    expect(calls).toEqual(['org'])
  })

  it('still finishes when storage cleanup fails after the rows are gone', async () => {
    const calls: string[] = []
    const db: AccountDb = {
      memberships: async () => [company()],
      removeFiles: async () => { calls.push('files'); throw new Error('storage') },
      deleteOrganization: async () => { calls.push('org') },
      deleteMembership: async () => { calls.push('member') },
      deleteAuthUser: async () => { calls.push('user') },
    }
    await expect(executeAccountDeletion(db, CALLER, { confirm: 'DELETE', companyNames: ['Northwind Doors'] })).resolves.toEqual({ ok: true })
    expect(calls).toEqual(['org', 'user', 'files'])
  })
})
