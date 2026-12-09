import { describe, expect, it } from 'vitest'
import { callUrl, navigateUrl, nextUpJob, todaysJobsFor } from '../../app/utils/myDay'
import type { Job } from '../../app/utils/types'

const TODAY = '2026-12-09'
const job = (o: Partial<Job>) => ({ id: 'x', status: 'scheduled', scheduledDate: TODAY, arrivalWindow: '8–10 AM', assigneeId: '', assigneeName: '', serviceAddress: '', customer: { name: 'C', phone: '' }, ...o }) as unknown as Job

describe('todaysJobsFor', () => {
  const jobs = [
    job({ id: 'late', arrivalWindow: '2–4 PM', assigneeId: 'me' }),
    job({ id: 'early', arrivalWindow: '8–10 AM', assigneeId: 'me' }),
    job({ id: 'other', assigneeId: 'you' }),
    job({ id: 'none' }),
    job({ id: 'named', assigneeName: 'Me' }),
    job({ id: 'cancelled', assigneeId: 'me', status: 'cancelled' }),
    job({ id: 'tomorrow', assigneeId: 'me', scheduledDate: '2026-12-10' }),
  ]
  it('tech mode shows only own jobs by id, in window order', () => {
    expect(todaysJobsFor(jobs, TODAY, { mineOnly: true, userId: 'me' }).map((j) => j.id)).toEqual(['early', 'late'])
  })
  it('shows nothing in mine mode without a user id', () => {
    expect(todaysJobsFor(jobs, TODAY, { mineOnly: true })).toEqual([])
  })
  it('everyone mode keeps all of today except cancelled', () => {
    expect(todaysJobsFor(jobs, TODAY, { mineOnly: false }).map((j) => j.id)).toEqual(['early', 'other', 'none', 'named', 'late'])
  })
})

describe('nextUpJob', () => {
  it('skips completed, invoiced, paid and cancelled', () => {
    const list = ['completed', 'invoiced', 'paid', 'cancelled'].map((status) => job({ status: status as Job['status'] }))
    expect(nextUpJob(list)).toBeUndefined()
    expect(nextUpJob([...list, job({ id: 'n', status: 'in_progress' })])?.id).toBe('n')
  })
})

describe('links', () => {
  it('builds navigate and call links, empty when data is missing', () => {
    expect(navigateUrl('1 Main St, Dallas')).toContain('q=1%20Main%20St%2C%20Dallas')
    expect(navigateUrl('  ')).toBe('')
    expect(callUrl('(469) 238-1831')).toBe('tel:4692381831')
    expect(callUrl('')).toBe('')
  })
})
