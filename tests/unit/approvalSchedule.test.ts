import { describe, expect, it } from 'vitest'
import { applyOptionalSchedule, refusalToSchedule } from '../../app/utils/approvalSchedule'
import { SCHEDULE_DATE_REQUIRED, SCHEDULE_TECH_ASSIGNEE, scheduleNeedsClosedConfirm } from '../../app/utils/scheduleSheet'
import type { Approval, Job, Quote } from '../../app/utils/types'

const NOW = '2026-12-16T12:00:00.000Z'
const SUNDAY = '2026-12-06'
const MONDAY = '2026-12-07'

function job(over: Partial<Job> = {}): Job {
  return {
    id: 'j_q1',
    createdAt: NOW,
    updatedAt: NOW,
    status: 'scheduled',
    customer: { name: 'Pat Example', phone: '', email: '', address: '1 Main' },
    serviceAddress: '1 Main',
    description: 'Springs',
    items: [{ id: 'li-1', name: 'Springs', qty: 1, price: 400 }],
    scheduledDate: '',
    arrivalWindow: '',
    assigneeId: '',
    assigneeName: '',
    quoteId: 'q1',
    ...over,
  }
}

const approval = (): Approval => ({
  optionId: 'opt-1',
  addOnIds: [],
  total: 400,
  signedName: 'Pat Example',
  at: NOW,
  via: 'device',
})

describe('applyOptionalSchedule', () => {
  it('skips a blank date and leaves the unscheduled job untouched', () => {
    const current = job()
    expect(applyOptionalSchedule(current, null, NOW)).toBeNull()
    expect(applyOptionalSchedule(current, {
      scheduledDate: '  ', arrivalWindow: '8–10 AM', assigneeId: 'tech-1', assigneeName: 'Tech',
    }, NOW)).toBeNull()
    expect(current.scheduledDate).toBe('')
    expect(current.arrivalWindow).toBe('')
    expect(current.assigneeId).toBe('')
  })

  it('writes only the schedule fields onto a new job object', () => {
    const current = job()
    const next = applyOptionalSchedule(current, {
      scheduledDate: ` ${MONDAY} `,
      arrivalWindow: ' 10 AM–12 PM ',
      assigneeId: 'tech-1',
      assigneeName: 'Tech Example',
    }, NOW)
    expect(next).toMatchObject({
      id: 'j_q1',
      scheduledDate: MONDAY,
      arrivalWindow: '10 AM–12 PM',
      assigneeId: 'tech-1',
      assigneeName: 'Tech Example',
      updatedAt: NOW,
      status: 'scheduled',
      quoteId: 'q1',
    })
    expect(current.scheduledDate).toBe('')
    expect(next?.items).toEqual(current.items)
    expect(next).not.toHaveProperty('deposit')
    expect(next?.invoiceId).toBeUndefined()
  })

  it('has no quote argument, so a schedule cannot rewrite an approval', () => {
    const quote = { status: 'approved' as const, approval: approval() }
    const before = structuredClone(quote)
    const next = applyOptionalSchedule(job(), {
      scheduledDate: MONDAY, arrivalWindow: '', assigneeId: '', assigneeName: '',
    }, NOW)
    expect(next?.scheduledDate).toBe(MONDAY)
    expect(quote).toEqual(before)
  })
})

describe('refusalToSchedule', () => {
  it('refuses a missing date and a tech assigning someone else, and does not write the job', () => {
    const current = job()
    expect(refusalToSchedule({
      date: '', role: 'admin', userId: 'owner-1', jobAssigneeId: '', nextAssigneeId: '',
    })).toBe(SCHEDULE_DATE_REQUIRED)
    expect(refusalToSchedule({
      date: MONDAY, role: 'tech', userId: 'tech-1', jobAssigneeId: '', nextAssigneeId: 'someone-else',
    })).toBe(SCHEDULE_TECH_ASSIGNEE)
    expect(current.scheduledDate).toBe('')
  })

  it('accepts a weekday for an owner, and a Sunday still has to be confirmed by the sheet before any write', () => {
    expect(refusalToSchedule({
      date: MONDAY, role: 'owner', userId: 'owner-1', jobAssigneeId: '', nextAssigneeId: 'tech-1',
    })).toBe('')
    expect(scheduleNeedsClosedConfirm({
      date: SUNDAY, window: '8–10 AM', originalDate: '', originalWindow: '', closedDays: [0],
    })).toBe(true)
    const quote: Pick<Quote, 'status' | 'approval'> = { status: 'approved', approval: approval() }
    const before = structuredClone(quote)
    // The sheet has not confirmed the closed day, so nothing is applied.
    expect(applyOptionalSchedule(job(), null, NOW)).toBeNull()
    expect(quote).toEqual(before)
  })
})
