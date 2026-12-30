import { describe, expect, it } from 'vitest'
import { assignmentEmail, decideAssignmentAlert, failureReason, resultForDelivery, type AssignmentFacts } from '../../server/utils/jobAssignmentNotify'

const base: AssignmentFacts = {
  currentAssigneeIds: ['tech-1'], alertAssigneeId: 'tech-1', assignedBy: 'admin-1',
  jobFound: true, jobDeleted: false, jobStatus: 'scheduled',
  assignee: { active: true, email: 'tech@example.com' }, assignerRole: 'admin',
}
const decide = (o: Partial<AssignmentFacts> = {}) => decideAssignmentAlert({ ...base, ...o })

describe('decideAssignmentAlert', () => {
  it('sends a new assignment or reassignment to an active member', () => {
    expect(decide()).toEqual({ action: 'send' })
    expect(decide({ assignerRole: 'owner' })).toEqual({ action: 'send' })
  })
  it.each([
    ['unassigned', { currentAssigneeIds: [] }],
    ['self', { assignedBy: 'tech-1' }],
    ['inactive', { assignee: { active: false, email: 'tech@example.com' } }],
    ['foreign or unknown assignee', { assignee: null }],
    ['no valid email', { assignee: { active: true, email: 'nope' } }],
    ['deleted', { jobDeleted: true }],
    ['missing job', { jobFound: false }],
    ['cancelled', { jobStatus: 'cancelled' }],
    ['tech assigner', { assignerRole: 'tech' as const }],
    ['reassigned again before processing', { currentAssigneeIds: ['tech-2'] }],
  ])('skips: %s', (_n, o) => {
    expect(decide(o as Partial<AssignmentFacts>).action).toBe('skip')
  })
  it('A -> B -> A: the second A row sends, the stale B row does not', () => {
    expect(decide({ currentAssigneeIds: ['A'], alertAssigneeId: 'A' }).action).toBe('send')
    expect(decide({ currentAssigneeIds: ['A'], alertAssigneeId: 'B' }).action).toBe('skip')
  })
  it('still sends when the alert tech is one of several current assignees', () => {
    expect(decide({ currentAssigneeIds: ['tech-1', 'tech-2'], alertAssigneeId: 'tech-1' }).action).toBe('send')
  })
})

describe('assignmentEmail', () => {
  const origin = 'https://app.example.test'
  const job = { customer: { name: 'Jo <b>Ann</b>', phone: '(555) 123-4567' }, serviceAddress: '1 Main St & Co', description: 'Spring "repair"', notes: 'Gate code\n1234', scheduledDate: '2026-12-14', arrivalWindow: '8-10 AM' }

  it('has the subject, details, tap-to-call, maps and Open job link', () => {
    const m = assignmentEmail({ business: 'Acme', jobId: 'job 1', job, origin })
    expect(m.subject).toBe('New job assigned to you: Jo <b>Ann</b>, Mon, Dec 14, 2026')
    expect(m.html).toContain('href="https://app.example.test/jobs/job%201"')
    expect(m.html).toContain('Open job')
    expect(m.html).toContain('href="tel:')
    expect(m.html).toContain('google.com/maps')
    expect(m.html).toContain('maps.apple.com')
    expect(m.html).toContain('8-10 AM')
    expect(m.text).toContain('Open job: https://app.example.test/jobs/job%201')
  })
  it('escapes job and customer text', () => {
    const { html } = assignmentEmail({ business: 'Acme', jobId: 'j', job, origin })
    expect(html).not.toContain('<b>Ann</b>')
    expect(html).toContain('Jo &lt;b&gt;Ann&lt;/b&gt;')
    expect(html).toContain('1 Main St &amp; Co')
    expect(html).toContain('Spring &quot;repair&quot;')
    expect(html).toContain('Gate code<br>1234')
  })
  it('handles a missing date, address and name', () => {
    const m = assignmentEmail({ business: 'Acme', jobId: 'j', job: {}, origin })
    expect(m.subject).toBe('New job assigned to you')
    expect(m.html).toContain('Not scheduled yet')
    expect(m.html).not.toContain('google.com/maps')
    expect(m.text).toContain('Address: Not entered')
  })
  it('leaves the date out of the subject when unscheduled', () => {
    expect(assignmentEmail({ business: 'A', jobId: 'j', job: { customer: { name: 'Pat' } }, origin }).subject).toBe('New job assigned to you: Pat')
  })
})

describe('resultForDelivery', () => {
  it('only a real send is recorded as sent', () => {
    expect(resultForDelivery('sent').status).toBe('sent')
    expect(resultForDelivery('redirected').status).toBe('redirected')
    expect(resultForDelivery('skipped').status).toBe('skipped')
  })
})

describe('failureReason', () => {
  it('keeps only fixed labels', () => {
    expect(failureReason({ statusCode: 502, data: { resendStatus: 403, resendName: 'validation_error' } })).toBe('resend-403-validation_error')
    expect(failureReason({ name: 'TimeoutError' })).toBe('resend-timeout')
    expect(failureReason({ statusCode: 500, message: 'Email isn’t set up on the server yet' })).toBe('email-not-configured')
    expect(failureReason(new Error('boom to a@b.com key re_123'))).toBe('error-Error')
  })
})
