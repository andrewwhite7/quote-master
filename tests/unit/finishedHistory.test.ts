import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const jobId = 'job1'
const insert = vi.fn()
const flush = vi.fn()
const requireManager = vi.fn()
const rows: Array<{ status: string, created_at: string }> = []
const query = {
  select: () => query,
  match: () => query,
  order: () => query,
  limit: () => ({ data: rows }),
  maybeSingle: () => ({ data: { data: { status: 'completed' } } }),
  insert,
}
vi.mock('../../server/utils/team', () => ({
  requireManager, isUuid: () => true, adminClient: () => ({ from: () => query }),
}))
vi.mock('../../server/utils/quotes', () => ({ appOrigin: () => 'https://example.test' }))
vi.mock('../../server/utils/jobFinishedNotify', () => ({
  JOB_FINISHED_KIND: 'job_finished', flushJobFinishedNotifications: flush,
  isFinishedStatus: () => true, isHistoricalJob: () => false,
}))

beforeEach(() => {
  rows.length = 0
  vi.resetAllMocks()
  requireManager.mockResolvedValue({ user: { id: 'manager' } })
  insert.mockResolvedValue({ error: null })
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('readBody', (event: unknown) => event)
})
afterEach(() => { vi.unstubAllGlobals() })

async function request(resendAfter?: string | null) {
  const { default: handler } = await import('../../server/api/jobs/finished-history.post')
  return handler({ orgId, jobId, resendAfter } as never)
}

it('reads history without sending and requires a manager', async () => {
  await request()
  expect(requireManager).toHaveBeenCalledWith(expect.anything(), orgId)
  expect(insert).not.toHaveBeenCalled()
  expect(flush).not.toHaveBeenCalled()
})

it('recovers a missing trigger row using the original unique key', async () => {
  await request(null)
  expect(insert).toHaveBeenCalledWith({ org_id: orgId, job_id: jobId, kind: 'job_finished', schedule_key: '' })
  expect(flush).toHaveBeenCalledOnce()
})

it('preserves a sent attempt and ignores stale repeat requests', async () => {
  rows.push({ status: 'sent', created_at: 'first' })
  await request('first')
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({ schedule_key: 'resend:first' }))
  rows.unshift({ status: 'sent', created_at: 'second' })
  await request('first')
  expect(insert).toHaveBeenCalledOnce()
  expect(flush).toHaveBeenCalledOnce()
})

it('retries a held attempt through the gate without inserting another row', async () => {
  rows.push({ status: 'pending', created_at: 'held' })
  await request('held')
  expect(insert).not.toHaveBeenCalled()
  expect(flush).toHaveBeenCalledOnce()
})
