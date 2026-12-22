import { createError } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const flush = vi.fn()
const caller = vi.fn()

vi.mock('../../server/utils/jobFinishedNotify', () => ({ flushJobFinishedNotifications: flush }))
vi.mock('../../server/utils/team', () => ({
  caller: (...args: unknown[]) => caller(...args),
  isUuid: (s: unknown) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s),
}))
vi.mock('../../server/utils/quotes', () => ({ appOrigin: () => 'https://app.example.test' }))

beforeEach(() => {
  vi.resetAllMocks()
  vi.resetModules()
  caller.mockResolvedValue({ user: { id: 'tech-1' }, role: 'tech' })
  flush.mockResolvedValue({
    sent: 1, redirected: 0, skipped: 0, held: 0, failed: 0,
    total: 999, balance: 50, payUrl: '/pay/secret', to: 'jane@example.com',
  })
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('readBody', async (event: { body?: unknown }) => event.body ?? { orgId: ORG })
})

it('lets a tech kick job-finished delivery and strips invoice totals from the response', async () => {
  const { default: handler } = await import('../../server/api/jobs/job-finished.post')
  const result = await handler({ body: { orgId: ORG } } as never)
  expect(caller).toHaveBeenCalled()
  expect(flush).toHaveBeenCalledWith({
    orgId: ORG,
    origin: 'https://app.example.test',
    userId: 'tech-1',
  })
  expect(result).toEqual({ sent: 1, redirected: 0, skipped: 0, held: 0, failed: 0 })
  expect(result).not.toHaveProperty('total')
  expect(result).not.toHaveProperty('balance')
  expect(result).not.toHaveProperty('payUrl')
  expect(JSON.stringify(result)).not.toMatch(/jane@example.com|\/pay\//)
})
