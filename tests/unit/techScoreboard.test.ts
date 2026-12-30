import { describe, expect, it } from 'vitest'
import type { ReportQuoteFact } from '../../app/utils/reportMetrics'
import {
  closerForQuote,
  jobsFromStored,
  quoteClosersFromStored,
  quoteCreatorsFromStored,
  summarizeTechScoreboard,
  type ReportJobFact,
} from '../../app/utils/techScoreboard'

const MONTH = '2026-12'
const ZONE = 'UTC'

function fact(over: Partial<ReportQuoteFact> & Pick<ReportQuoteFact, 'id'>): ReportQuoteFact {
  return {
    status: 'sent',
    createdAt: '2026-12-02T15:00:00.000Z',
    lastSentAt: '2026-12-02T15:00:00.000Z',
    declinedAt: null,
    approvedAt: null,
    optionId: null,
    approvalTotal: null,
    options: [{ id: 'b', tier: 'Better' }],
    firstSentAt: '2026-12-02T15:00:00.000Z',
    linkExpiresAt: '2027-01-02T15:00:00.000Z',
    ...over,
  }
}

function job(over: Partial<ReportJobFact> & Pick<ReportJobFact, 'id'>): ReportJobFact {
  return {
    status: 'completed',
    quoteId: null,
    assigneeId: 'tech-a',
    assigneeName: 'Alex',
    startedAt: '2026-12-10T15:00:00.000Z',
    completedAt: '2026-12-10T15:42:00.000Z',
    updatedAt: '2026-12-10T15:42:00.000Z',
    ...over,
  }
}

describe('tech scoreboard aggregation', () => {
  it('groups close rate, revenue, ticket, jobs, and time by who closed the quote and sorts by revenue', () => {
    const rows = summarizeTechScoreboard({
      facts: [
        fact({ id: 'q-a1', status: 'approved', approvedAt: '2026-12-10T16:00:00.000Z', optionId: 'b', approvalTotal: 400 }),
        fact({ id: 'q-a2', status: 'declined', declinedAt: '2026-12-05T00:00:00.000Z' }),
        fact({ id: 'q-b1', status: 'approved', approvedAt: '2026-12-11T16:00:00.000Z', optionId: 'b', approvalTotal: 200 }),
      ],
      jobs: [
        job({ id: 'j-a', quoteId: 'q-a1', assigneeId: 'tech-a', assigneeName: 'Alex' }),
        job({
          id: 'j-b',
          quoteId: 'q-b1',
          assigneeId: 'tech-b',
          assigneeName: 'Blair',
          startedAt: '2026-12-11T14:00:00.000Z',
          completedAt: '2026-12-11T15:15:00.000Z',
        }),
      ],
      creators: new Map([['q-a1', 'tech-a'], ['q-a2', 'tech-a'], ['q-b1', 'tech-b']]),
      members: new Map([['tech-a', 'Alex'], ['tech-b', 'Blair']]),
      month: MONTH,
      timeZone: ZONE,
    })
    expect(rows.map((r) => r.name)).toEqual(['Alex', 'Blair'])
    expect(rows[0]).toMatchObject({
      techId: 'tech-a',
      sent: 2,
      approved: 1,
      closeRate: 0.5,
      revenue: 400,
      averageTicket: 400,
      jobsDone: 1,
      avgTimeLabel: '42m',
    })
    expect(rows[1]).toMatchObject({
      techId: 'tech-b',
      sent: 1,
      closeRate: 1,
      revenue: 200,
      jobsDone: 1,
      avgTimeLabel: '1h 15m',
    })
  })

  it('puts unassigned quotes and jobs in Unassigned, and keeps a jobs-only tech with no quotes', () => {
    const rows = summarizeTechScoreboard({
      facts: [
        fact({ id: 'q-open' }),
        fact({ id: 'q-sold', status: 'approved', approvedAt: '2026-12-08T00:00:00.000Z', optionId: 'b', approvalTotal: 150, firstSentAt: null, lastSentAt: null }),
      ],
      jobs: [
        job({ id: 'j-open', quoteId: 'q-open', status: 'scheduled', assigneeId: '', assigneeName: '', startedAt: null, completedAt: null }),
        job({ id: 'j-sold', quoteId: 'q-sold', assigneeId: '', assigneeName: '', startedAt: null, completedAt: '2026-12-08T18:00:00.000Z' }),
        job({
          id: 'j-casey',
          assigneeId: 'tech-c',
          assigneeName: 'Casey',
          startedAt: null,
          completedAt: '2026-12-09T18:00:00.000Z',
        }),
      ],
      month: MONTH,
      timeZone: ZONE,
    })
    const unassigned = rows.find((r) => r.name === 'Unassigned')
    const casey = rows.find((r) => r.name === 'Casey')
    expect(unassigned).toMatchObject({
      sent: 1,
      approved: 0,
      closeRate: 0,
      revenue: 150,
      jobsDone: 1,
      avgTimeLabel: '—',
    })
    expect(casey).toMatchObject({
      sent: 0,
      closeRate: null,
      revenue: 0,
      averageTicket: null,
      jobsDone: 1,
      avgTimeLabel: '—',
    })
  })

  it('omits Unassigned when every quote and job in range has a tech', () => {
    const rows = summarizeTechScoreboard({
      facts: [fact({ id: 'q1', status: 'approved', approvedAt: '2026-12-10T00:00:00.000Z', optionId: 'b', approvalTotal: 90 })],
      jobs: [job({ id: 'j1', quoteId: 'q1' })],
      creators: new Map([['q1', 'tech-a']]),
      members: new Map([['tech-a', 'Alex']]),
      month: MONTH,
      timeZone: ZONE,
    })
    expect(rows.map((r) => r.name)).toEqual(['Alex'])
  })

  it('ignores inverted timestamps in the average and reads stored job rows', () => {
    const stored = jobsFromStored([
      {
        id: 'j1',
        deleted: false,
        data: {
          status: 'paid',
          quoteId: 'q1',
          assigneeId: 'tech-a',
          assigneeName: 'Alex',
          startedAt: '2026-12-10T16:00:00.000Z',
          completedAt: '2026-12-10T15:00:00.000Z',
          updatedAt: '2026-12-10T16:00:00.000Z',
        },
      },
      { id: 'gone', deleted: true, data: { status: 'completed' } },
    ])
    expect(stored).toHaveLength(1)
    const rows = summarizeTechScoreboard({
      facts: [],
      jobs: stored,
      month: MONTH,
      timeZone: ZONE,
    })
    expect(rows[0]?.avgTimeLabel).toBe('—')
    expect(quoteCreatorsFromStored([{ id: 'q1', created_by: 'tech-a' }, { id: 'skip', deleted: true, created_by: 'x' }]).get('q1')).toBe('tech-a')
  })

  it('breaks a revenue tie with jobs done', () => {
    const rows = summarizeTechScoreboard({
      facts: [
        fact({ id: 'q1', status: 'approved', approvedAt: '2026-12-10T00:00:00.000Z', optionId: 'b', approvalTotal: 100 }),
        fact({ id: 'q2', status: 'approved', approvedAt: '2026-12-10T00:00:00.000Z', optionId: 'b', approvalTotal: 100 }),
      ],
      jobs: [
        job({ id: 'j1', quoteId: 'q1', assigneeId: 'tech-a', assigneeName: 'Alex' }),
        job({ id: 'j2', quoteId: 'q2', assigneeId: 'tech-b', assigneeName: 'Blair' }),
        job({ id: 'j3', assigneeId: 'tech-b', assigneeName: 'Blair', startedAt: null }),
      ],
      creators: new Map([['q1', 'tech-a'], ['q2', 'tech-b']]),
      members: new Map([['tech-a', 'Alex'], ['tech-b', 'Blair']]),
      month: MONTH,
      timeZone: ZONE,
    })
    expect(rows.map((r) => r.name)).toEqual(['Blair', 'Alex'])
  })

  it('credits the owner who closed the quote, not the tech later assigned to the job', () => {
    const rows = summarizeTechScoreboard({
      facts: [fact({ id: 'q-own', status: 'approved', approvedAt: '2026-12-10T16:00:00.000Z', optionId: 'b', approvalTotal: 400 })],
      jobs: [job({ id: 'j-own', quoteId: 'q-own', assigneeId: 'tech-a', assigneeName: 'Alex' })],
      creators: new Map([['q-own', 'owner-1']]),
      closers: new Map([['q-own', 'owner-1']]),
      members: new Map([['owner-1', 'Owner'], ['tech-a', 'Alex']]),
      month: MONTH,
      timeZone: ZONE,
    })
    expect(rows.find((r) => r.techId === 'owner-1')).toMatchObject({ revenue: 400, closeRate: 1, jobsDone: 0 })
    expect(rows.find((r) => r.techId === 'tech-a')).toMatchObject({ revenue: 0, jobsDone: 1 })
  })

  it('credits a tech who closed their own quote', () => {
    const rows = summarizeTechScoreboard({
      facts: [fact({ id: 'q-tech', status: 'approved', approvedAt: '2026-12-10T16:00:00.000Z', optionId: 'b', approvalTotal: 180 })],
      jobs: [job({ id: 'j-tech', quoteId: 'q-tech', assigneeId: 'tech-a', assigneeName: 'Alex' })],
      creators: new Map([['q-tech', 'tech-a']]),
      members: new Map([['tech-a', 'Alex']]),
      month: MONTH,
      timeZone: ZONE,
    })
    expect(rows.find((r) => r.techId === 'tech-a')).toMatchObject({ revenue: 180, closeRate: 1, jobsDone: 1 })
  })

  it('does not change sale credit when a job has several assignees', () => {
    const rows = summarizeTechScoreboard({
      facts: [fact({ id: 'q-multi', status: 'approved', approvedAt: '2026-12-10T16:00:00.000Z', optionId: 'b', approvalTotal: 250 })],
      jobs: [job({
        id: 'j-multi', quoteId: 'q-multi', assigneeId: 'tech-a', assigneeName: 'Alex',
        assigneeIds: ['tech-a', 'tech-b'], assigneeNames: ['Alex', 'Blair'],
      })],
      closers: new Map([['q-multi', 'owner-1']]),
      members: new Map([['owner-1', 'Owner'], ['tech-a', 'Alex'], ['tech-b', 'Blair']]),
      month: MONTH,
      timeZone: ZONE,
    })
    expect(rows.find((r) => r.techId === 'owner-1')).toMatchObject({ revenue: 250, jobsDone: 0 })
    expect(rows.find((r) => r.techId === 'tech-a')?.jobsDone).toBe(1)
    expect(rows.find((r) => r.techId === 'tech-b')?.jobsDone).toBe(1)
    expect(closerForQuote('q-multi', new Map([['q-multi', 'owner-1']]), new Map([['q-multi', 'tech-a']])).techId).toBe('owner-1')
    expect(quoteClosersFromStored([{ id: 'q-multi', data: { approval: { markedById: 'owner-1' } } }]).get('q-multi')).toBe('owner-1')
  })
})
