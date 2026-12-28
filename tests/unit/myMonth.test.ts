import { describe, expect, it } from 'vitest'
import { summarizeMyMonth, type MyMonthInvoice, type MyMonthJob } from '../../app/utils/myMonth'

const MONTH = '2026-12'
const ZONE = 'UTC'
const TECH = 'tech-1'

function job(over: Partial<MyMonthJob> & Pick<MyMonthJob, 'id'>): MyMonthJob {
  return {
    status: 'completed',
    assigneeId: TECH,
    completedAt: '2026-12-08T15:00:00.000Z',
    updatedAt: '2026-12-08T15:00:00.000Z',
    ...over,
  }
}

describe('tech my month', () => {
  it('counts only this tech’s completed jobs and invoices', () => {
    const jobs: MyMonthJob[] = [
      job({ id: 'mine' }),
      job({ id: 'other', assigneeId: 'tech-2' }),
      job({ id: 'open', status: 'scheduled' }),
      job({ id: 'old', completedAt: '2026-11-08T15:00:00.000Z' }),
    ]
    const invoices: MyMonthInvoice[] = [
      { jobId: 'mine', total: 250, createdAt: '2026-12-09T15:00:00.000Z' },
      { jobId: 'other', total: 999, createdAt: '2026-12-09T15:00:00.000Z' },
      { jobId: 'mine', total: 40, createdAt: '2026-11-09T15:00:00.000Z' },
    ]
    expect(summarizeMyMonth({ jobs, invoices, techId: TECH, month: MONTH, timeZone: ZONE })).toEqual({
      month: MONTH,
      timeZone: ZONE,
      jobsDone: 1,
      invoiced: 250,
    })
  })

  it('does not include another tech’s jobs even when they share a company', () => {
    const summary = summarizeMyMonth({
      jobs: [job({ id: 'theirs', assigneeId: 'tech-2' })],
      invoices: [{ jobId: 'theirs', total: 500, createdAt: '2026-12-09T15:00:00.000Z' }],
      techId: TECH,
      month: MONTH,
      timeZone: ZONE,
    })
    expect(summary.jobsDone).toBe(0)
    expect(summary.invoiced).toBe(0)
  })
})
