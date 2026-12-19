import { describe, expect, it } from 'vitest'
import {
  listTuneUps,
  techTuneUpRedirect,
  tuneUpEmailDraft,
  tuneUpEnabled,
  tuneUpIntervalMonths,
  tuneUpRowId,
  type TuneUpJob,
  type TuneUpWarranty,
} from '../../app/utils/tuneUp'

const today = '2026-12-19'

function job(partial: Partial<TuneUpJob> & { id: string }): TuneUpJob {
  return {
    status: 'completed',
    completedAt: '2025-12-01T15:00:00.000Z',
    customerId: 'cust-1',
    customer: { name: 'Pat Lee', phone: '469-555-0144', email: 'pat@example.com', address: '10 Oak St' },
    serviceAddress: '10 Oak St',
    description: 'Spring replacement',
    items: [{ name: 'Spring replacement' }],
    ...partial,
  }
}

function warranty(partial: Partial<TuneUpWarranty> & { id: string }): TuneUpWarranty {
  return {
    customerId: 'cust-1',
    customer: { name: 'Pat Lee', phone: '469-555-0144', email: 'pat@example.com', address: '10 Oak St' },
    serviceAddress: '10 Oak St',
    startDate: '2025-12-01',
    jobId: 'job-1',
    optionName: 'Spring package',
    components: [{ label: 'Springs', coverage: 'covered', expiresAt: '2027-12-01', lifetime: false }],
    ...partial,
  }
}

describe('tune-up settings', () => {
  it('defaults the list on and the interval to 12 months', () => {
    expect(tuneUpEnabled(undefined)).toBe(true)
    expect(tuneUpEnabled({ tuneUpList: false })).toBe(false)
    expect(tuneUpIntervalMonths(undefined)).toBe(12)
    expect(tuneUpIntervalMonths({ tuneUpIntervalMonths: 6 })).toBe(6)
    expect(tuneUpIntervalMonths({ tuneUpIntervalMonths: 99 })).toBe(36)
  })
})

describe('listTuneUps', () => {
  it('lists a customer whose last completed job was 12 months ago', () => {
    const rows = listTuneUps({
      jobs: [job({ id: 'job-1' })],
      warranties: [warranty({ id: 'w_job-1' })],
      today,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'c:cust-1',
      name: 'Pat Lee',
      address: '10 Oak St',
      lastJobDate: '2025-12-01',
      workDone: 'Spring replacement',
      reasons: ['interval'],
    })
  })

  it('does not list a customer whose last job was last month', () => {
    const rows = listTuneUps({
      jobs: [job({ id: 'job-new', completedAt: '2026-11-01T12:00:00.000Z' })],
      warranties: [],
      today,
    })
    expect(rows).toEqual([])
  })

  it('lists a recent customer when a warranty ends within 30 days', () => {
    const rows = listTuneUps({
      jobs: [job({ id: 'job-new', completedAt: '2026-11-01T12:00:00.000Z' })],
      warranties: [warranty({
        id: 'w_job-new',
        startDate: '2026-11-01',
        components: [{ label: 'Springs', coverage: 'covered', expiresAt: '2027-01-05', lifetime: false }],
      })],
      today,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reasons).toEqual(['warranty'])
    expect(rows[0]?.warrantyEndsOn).toBe('2027-01-05')
  })

  it('uses warranty start when there is no completed job', () => {
    const rows = listTuneUps({
      jobs: [],
      warranties: [warranty({ id: 'w_manual', jobId: undefined, startDate: '2025-11-15' })],
      today,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.lastJobDate).toBe('2025-11-15')
    expect(rows[0]?.reasons).toContain('interval')
  })

  it('hides a marked row until the cycle changes', () => {
    const jobs = [job({ id: 'job-1' })]
    const warranties = [warranty({ id: 'w_job-1' })]
    const first = listTuneUps({ jobs, warranties, today })
    const hidden = listTuneUps({
      jobs,
      warranties,
      today,
      marks: [{ id: first[0]!.id, status: 'skip', cycleKey: first[0]!.cycleKey }],
    })
    expect(hidden).toEqual([])
    const next = listTuneUps({
      jobs: [...jobs, job({ id: 'job-2', completedAt: '2026-12-01T12:00:00.000Z', description: 'Tune-up' })],
      warranties,
      today: '2027-11-15',
      marks: [{ id: first[0]!.id, status: 'contacted', cycleKey: first[0]!.cycleKey }],
    })
    expect(next).toHaveLength(1)
    expect(next[0]?.lastJobId).toBe('job-2')
  })

  it('returns nothing when the list is turned off', () => {
    expect(listTuneUps({
      jobs: [job({ id: 'job-1' })],
      warranties: [],
      settings: { tuneUpList: false },
      today,
    })).toEqual([])
  })

  it('starts the due window one month before a custom interval', () => {
    const rows = listTuneUps({
      jobs: [job({ id: 'job-1', completedAt: '2026-07-19T12:00:00.000Z' })],
      warranties: [],
      settings: { tuneUpIntervalMonths: 6 },
      today,
    })
    expect(rows).toHaveLength(1)
    expect(listTuneUps({
      jobs: [job({ id: 'job-1', completedAt: '2026-08-19T12:00:00.000Z' })],
      warranties: [],
      settings: { tuneUpIntervalMonths: 6 },
      today,
    })).toEqual([])
  })

  it('ignores voided warranties and unfinished jobs', () => {
    expect(listTuneUps({
      jobs: [job({ id: 'open', status: 'scheduled', completedAt: undefined })],
      warranties: [warranty({ id: 'w_void', voidedAt: '2026-01-01', startDate: '2025-01-01' })],
      today,
    })).toEqual([])
  })
})

describe('tune-up helpers', () => {
  it('keys a row by customer id, then phone', () => {
    expect(tuneUpRowId({ customerId: 'abc' })).toBe('c:abc')
    expect(tuneUpRowId({ phone: '469-555-0144' })).toBe('p:4695550144')
  })

  it('writes a booking note and never a price', () => {
    const draft = tuneUpEmailDraft({
      name: 'Pat Lee',
      workDone: 'Spring replacement',
      lastJobDate: '2025-12-01',
      reasons: ['interval'],
      warrantyEndsOn: '',
    }, { business: 'Oak Door Co', phone: '469-555-0100' })
    expect(draft.subject).toMatch(/tune-up/)
    expect(draft.text).toMatch(/Call 469-555-0100 to book a tune-up/)
    expect(draft.text).not.toMatch(/\$/)
    expect(draft.text).not.toMatch(/price/i)
  })

  it('sends a tech home from the tune-up list', () => {
    expect(techTuneUpRedirect('/tune-up', 'tech')).toBe('/')
    expect(techTuneUpRedirect('/tune-up', 'owner')).toBeNull()
    expect(techTuneUpRedirect('/reports', 'tech')).toBeNull()
  })
})
