import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const getOrg = vi.fn()
const rpc = vi.fn()
const from = vi.fn()

vi.mock('../../server/utils/quotes', () => ({ getOrg: (...args: unknown[]) => getOrg(...args) }))
vi.mock('../../server/utils/team', () => ({ adminClient: () => ({ from, rpc }) }))
vi.mock('../../server/utils/stripe', () => ({
  publicInvoice: vi.fn(),
  toCents: (n: number) => Math.round(n * 100),
}))
vi.mock('../../server/utils/stripeConnect', () => ({ orgPaymentRoute: async () => ({ kind: 'none' }) }))
vi.mock('../../server/utils/customerPortal', () => ({
  isCustomerId: () => true,
  mintPortalLink: vi.fn(),
  portalAccessOk: vi.fn(),
  portalSecret: () => 'secret',
  tokenForRow: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  getOrg.mockResolvedValue({
    name: 'QA', business: 'QA Doors', qaSandbox: false,
    settings: { notifyJobFinished: true, quietHoursStart: '21:00', quietHoursEnd: '08:00', timeZone: 'America/Chicago' },
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('flushJobFinishedNotifications', () => {
  it('holds pending rows during quiet hours and does not claim or send', async () => {
    const update = vi.fn(() => ({ eq: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) }))
    from.mockImplementation((table: string) => {
      if (table !== 'customer_notifications') throw new Error(table)
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: async () => ({ count: 2, error: null }),
            }),
          }),
        }),
        update,
      }
    })
    const { flushJobFinishedNotifications } = await import('../../server/utils/jobFinishedNotify')
    const result = await flushJobFinishedNotifications({
      orgId: ORG,
      origin: 'https://app.example.test',
      userId: 'tech-1',
      at: new Date('2026-12-23T04:30:00.000Z'),
    })
    expect(result).toEqual({ sent: 0, redirected: 0, skipped: 0, held: 2, failed: 0 })
    expect(rpc).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalled()
  })

  it('claims and skips when the toggle is off, without sending', async () => {
    getOrg.mockResolvedValue({
      name: 'QA', business: 'QA Doors', qaSandbox: false,
      settings: { notifyJobFinished: false },
    })
    rpc.mockResolvedValue({ data: [{ job_id: 'job-1', schedule_key: '', attempts: 1 }], error: null })
    const updates: Array<Record<string, unknown>> = []
    from.mockImplementation((table: string) => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        update: (patch: Record<string, unknown>) => {
          updates.push(patch)
          return builder
        },
        match: async () => ({ error: null }),
        maybeSingle: async () => {
          if (table === 'jobs') {
            return { data: { data: { status: 'completed', customer: { email: 'jane@example.com' } }, deleted: false }, error: null }
          }
          return { data: null, error: null }
        },
      }
      return builder
    })
    const { flushJobFinishedNotifications } = await import('../../server/utils/jobFinishedNotify')
    const result = await flushJobFinishedNotifications({
      orgId: ORG,
      origin: 'https://app.example.test',
      userId: 'owner-1',
      at: new Date('2026-12-23T16:00:00.000Z'),
    })
    expect(rpc).toHaveBeenCalledWith('claim_job_finished_notifications', { p_org_id: ORG, p_limit: 40 })
    expect(result.skipped).toBe(1)
    expect(result.sent).toBe(0)
    expect(updates.some((u) => u.status === 'skipped')).toBe(true)
  })
})
