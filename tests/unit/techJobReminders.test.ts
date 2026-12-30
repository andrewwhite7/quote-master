import { describe, expect, it } from 'vitest'
import {
  TECH_1H_BEFORE,
  TECH_DAY_BEFORE,
  TECH_MORNING_OF,
  arrivalStartMinutes,
  inDayBeforeWindow,
  inMorningOfWindow,
  inOneHourBeforeWindow,
  jobStartUtc,
  techReminderEligibility,
  techReminderDedupeKey,
  techReminderEmail,
  techReminderScheduleKey,
  techRemindersEnabled,
  techTomorrowInZone,
} from '../../server/utils/techJobReminders'

const TZ = 'America/Chicago'
const job = {
  status: 'scheduled',
  scheduledDate: '2026-12-28',
  arrivalWindow: '8–10 AM',
  assigneeId: 'tech-1',
  customer: { name: 'Pat Lee', phone: '(555) 123-4567' },
  serviceAddress: '1 Main St',
  description: 'Spring swap',
  notes: 'Gate 12',
  createdAt: '2026-12-20T15:00:00.000Z',
}
const assignee = { active: true, email: 'tech@example.com' }
const row = { deleted: false }

describe('arrival window start', () => {
  it.each([
    ['10 AM–12 PM', 10 * 60],
    ['10AM-12PM', 10 * 60],
    ['8:00 AM – 10:00 AM', 8 * 60],
    ['2–4 PM', 14 * 60],
    ['2-4 PM', 14 * 60],
    ['8–10 AM', 8 * 60],
    ['12–2 PM', 12 * 60],
    ['10–12 PM', 10 * 60],
    ['11–1 PM', 11 * 60],
    ['10:30–12:30 PM', 10 * 60 + 30],
    ['8 — 10 AM', 8 * 60],
    ['8 to 10 AM', 8 * 60],
  ])('parses %s as %s minutes', (window, minutes) => {
    expect(arrivalStartMinutes(window)).toBe(minutes)
  })
})

describe('schedule key and start', () => {
  it('keys a dated window by local start, and a missing window by date', () => {
    expect(arrivalStartMinutes('8–10 AM')).toBe(8 * 60)
    expect(techReminderScheduleKey(job)).toBe('2026-12-28T08:00')
    expect(techReminderScheduleKey({ scheduledDate: '2026-12-28', arrivalWindow: '10 AM–12 PM' })).toBe('2026-12-28T10:00')
    expect(techReminderScheduleKey({ scheduledDate: '2026-12-28', arrivalWindow: '2–4 PM' })).toBe('2026-12-28T14:00')
    expect(techReminderScheduleKey({ scheduledDate: '2026-12-28', arrivalWindow: '' })).toBe('2026-12-28')
  })
  it('changes the key when the job is rescheduled so an old send cannot block the new time', () => {
    const original = techReminderScheduleKey(job)
    const next = techReminderScheduleKey({ ...job, scheduledDate: '2026-12-29', arrivalWindow: '10 AM–12 PM' })
    expect(original).toBe('2026-12-28T08:00')
    expect(next).toBe('2026-12-29T10:00')
    expect(next).not.toBe(original)
  })
  it('changes the key when only the arrival window moves on the same day', () => {
    const morning = techReminderScheduleKey({ scheduledDate: '2026-12-28', arrivalWindow: '10 AM–12 PM' })
    const afternoon = techReminderScheduleKey({ scheduledDate: '2026-12-28', arrivalWindow: '2–4 PM' })
    expect(morning).toBe('2026-12-28T10:00')
    expect(afternoon).toBe('2026-12-28T14:00')
    expect(afternoon).not.toBe(morning)
  })
  it('keeps the same key for a second cron tick of the same start, so the send is not repeated', () => {
    expect(techReminderScheduleKey(job)).toBe(techReminderScheduleKey({ ...job }))
  })
  it('reads the start in the company timezone', () => {
    expect(jobStartUtc(TZ, job)?.toISOString()).toBe('2026-12-28T14:00:00.000Z')
    expect(jobStartUtc(TZ, { scheduledDate: '2026-12-28', arrivalWindow: '10 AM–12 PM' })?.toISOString()).toBe('2026-12-28T16:00:00.000Z')
    expect(jobStartUtc(TZ, { scheduledDate: '2026-12-28', arrivalWindow: '2–4 PM' })?.toISOString()).toBe('2026-12-28T20:00:00.000Z')
  })
})

describe('morning-of window', () => {
  it('opens at 7:00 company time and stays open until the job starts', () => {
    expect(inMorningOfWindow(new Date('2026-12-28T12:59:00Z'), TZ, job)).toBe(false) // 6:59 CST
    expect(inMorningOfWindow(new Date('2026-12-28T13:00:00Z'), TZ, job)).toBe(true) // 7:00 CST
    expect(inMorningOfWindow(new Date('2026-12-28T13:45:00Z'), TZ, job)).toBe(true)
    expect(inMorningOfWindow(new Date('2026-12-28T14:00:00Z'), TZ, job)).toBe(false) // 8:00 start
  })
  it('uses the company timezone, not UTC', () => {
    // 13:00 UTC is 7:00 in Chicago and 8:00 in New York.
    expect(inMorningOfWindow(new Date('2026-12-28T12:00:00Z'), 'America/New_York', job)).toBe(true)
    expect(inMorningOfWindow(new Date('2026-12-28T12:00:00Z'), TZ, job)).toBe(false)
  })
})

describe('day-before window', () => {
  // 6:00 PM CST on Dec 27 is 00:00 UTC Dec 28. Tomorrow's job is Dec 28.
  const atSix = new Date('2026-12-28T00:00:00Z')
  it('opens at 6:00 PM company time and closes at 7:00 PM', () => {
    expect(inDayBeforeWindow(new Date('2026-12-27T23:59:00Z'), TZ, job)).toBe(false) // 5:59 CST
    expect(inDayBeforeWindow(atSix, TZ, job)).toBe(true)
    expect(inDayBeforeWindow(new Date('2026-12-28T00:45:00Z'), TZ, job)).toBe(true) // 6:45 CST
    expect(inDayBeforeWindow(new Date('2026-12-28T01:00:00Z'), TZ, job)).toBe(false) // 7:00 CST
  })
  it('uses the company timezone, not UTC', () => {
    // 00:00 UTC Dec 28 is 6:00 PM in Chicago and 7:00 PM in New York.
    expect(inDayBeforeWindow(atSix, TZ, job)).toBe(true)
    expect(inDayBeforeWindow(atSix, 'America/New_York', job)).toBe(false)
    expect(inDayBeforeWindow(new Date('2026-12-27T23:00:00Z'), 'America/New_York', job)).toBe(true)
  })
  it('lands on 6:00 PM local time across DST', () => {
    // Spring forward: Mar 8 2026. Evening before is still CST.
    const createdAt = '2026-01-15T15:00:00.000Z'
    const springJob = { ...job, scheduledDate: '2026-03-08', createdAt }
    expect(inDayBeforeWindow(new Date('2026-03-07T23:59:00Z'), TZ, springJob)).toBe(false) // 5:59 CST
    expect(inDayBeforeWindow(new Date('2026-03-08T00:00:00Z'), TZ, springJob)).toBe(true) // 6:00 CST
    // After the jump, 6:00 PM CDT is 23:00 UTC. Job is the next calendar day.
    const afterSpring = { ...job, scheduledDate: '2026-03-10', createdAt }
    expect(inDayBeforeWindow(new Date('2026-03-09T22:59:00Z'), TZ, afterSpring)).toBe(false) // 5:59 CDT
    expect(inDayBeforeWindow(new Date('2026-03-09T23:00:00Z'), TZ, afterSpring)).toBe(true) // 6:00 CDT
    // Fall back: Nov 1 2026. Evening of Oct 31 is CDT; evening of Nov 1 is CST.
    const fallEve = { ...job, scheduledDate: '2026-11-01', createdAt }
    expect(inDayBeforeWindow(new Date('2026-10-31T22:59:00Z'), TZ, fallEve)).toBe(false) // 5:59 CDT
    expect(inDayBeforeWindow(new Date('2026-10-31T23:00:00Z'), TZ, fallEve)).toBe(true) // 6:00 CDT
    const afterFall = { ...job, scheduledDate: '2026-11-02', createdAt }
    expect(inDayBeforeWindow(new Date('2026-11-01T23:59:00Z'), TZ, afterFall)).toBe(false) // 5:59 CST
    expect(inDayBeforeWindow(new Date('2026-11-02T00:00:00Z'), TZ, afterFall)).toBe(true) // 6:00 CST
  })
  it('does not treat today or the day after tomorrow as due', () => {
    expect(inDayBeforeWindow(atSix, TZ, { ...job, scheduledDate: '2026-12-27' })).toBe(false)
    expect(inDayBeforeWindow(atSix, TZ, { ...job, scheduledDate: '2026-12-29' })).toBe(false)
    expect(techTomorrowInZone(atSix, TZ)).toBe('2026-12-28')
  })
  it('skips a job created at or after 6:00 PM that evening', () => {
    expect(inDayBeforeWindow(new Date('2026-12-28T00:15:00Z'), TZ, {
      ...job, createdAt: '2026-12-28T00:05:00.000Z',
    })).toBe(false)
    expect(inDayBeforeWindow(new Date('2026-12-28T00:15:00Z'), TZ, {
      ...job, createdAt: '2026-12-27T23:59:00.000Z',
    })).toBe(true)
  })
  it('skips a job assigned to the current tech at or after 6:00 PM that evening', () => {
    expect(inDayBeforeWindow(new Date('2026-12-28T00:15:00Z'), TZ, {
      ...job, assignedAt: '2026-12-28T00:10:00.000Z',
    })).toBe(false)
    expect(inDayBeforeWindow(new Date('2026-12-28T00:15:00Z'), TZ, {
      ...job, assignedAt: '2026-12-27T23:00:00.000Z',
    })).toBe(true)
  })
})

describe('1-hour-before window', () => {
  const start = jobStartUtc(TZ, job)!
  it('is open in the last hour before start and closed otherwise', () => {
    expect(inOneHourBeforeWindow(new Date('2026-12-28T12:59:00Z'), start)).toBe(false)
    expect(inOneHourBeforeWindow(new Date('2026-12-28T13:00:00Z'), start)).toBe(true)
    expect(inOneHourBeforeWindow(new Date('2026-12-28T13:45:00Z'), start)).toBe(true)
    expect(inOneHourBeforeWindow(new Date('2026-12-28T14:00:00Z'), start)).toBe(false)
  })
  it('does not fire without a parseable start', () => {
    expect(inOneHourBeforeWindow(new Date('2026-12-28T13:00:00Z'), jobStartUtc(TZ, { ...job, arrivalWindow: '' }))).toBe(false)
  })
  it('is open at 9:15 AM CST for a 10 AM–12 PM start', () => {
    const start = jobStartUtc(TZ, { scheduledDate: '2026-12-28', arrivalWindow: '10 AM–12 PM' })
    expect(inOneHourBeforeWindow(new Date('2026-12-28T15:15:00Z'), start)).toBe(true)
    expect(inOneHourBeforeWindow(new Date('2026-12-28T14:59:00Z'), start)).toBe(false)
  })
  it('is open at 1:15 PM CST for a 2–4 PM start', () => {
    const start = jobStartUtc(TZ, { scheduledDate: '2026-12-28', arrivalWindow: '2–4 PM' })
    expect(inOneHourBeforeWindow(new Date('2026-12-28T19:15:00Z'), start)).toBe(true)
    expect(inOneHourBeforeWindow(new Date('2026-12-28T18:59:00Z'), start)).toBe(false)
  })
})

describe('eligibility', () => {
  const atMorning = new Date('2026-12-28T13:15:00Z')
  const atHour = new Date('2026-12-28T13:15:00Z')
  const atDayBefore = new Date('2026-12-28T00:15:00Z') // 6:15 PM CST Dec 27
  const decide = (o: { type?: typeof TECH_MORNING_OF | typeof TECH_1H_BEFORE | typeof TECH_DAY_BEFORE, job?: typeof job & { assigneeIds?: string[] }, assignee?: typeof assignee | null, row?: { deleted?: boolean }, at?: Date, assigneeId?: string } = {}) =>
    techReminderEligibility(o.row ?? row, o.job ?? job, {
      type: o.type ?? TECH_MORNING_OF,
      at: o.at ?? atMorning,
      timeZone: TZ,
      assignee: o.assignee === undefined ? assignee : o.assignee,
      assigneeId: o.assigneeId,
    })

  it('accepts a scheduled assigned job with an email in each window', () => {
    expect(decide()).toEqual({ ok: true })
    expect(decide({ type: TECH_1H_BEFORE, at: atHour })).toEqual({ ok: true })
    expect(decide({ type: TECH_DAY_BEFORE, at: atDayBefore })).toEqual({ ok: true })
  })
  it('does not send a late day-before email when the job is created or assigned after 6 PM', () => {
    expect(decide({
      type: TECH_DAY_BEFORE,
      at: new Date('2026-12-28T00:20:00Z'),
      job: { ...job, createdAt: '2026-12-28T00:10:00.000Z' },
    })).toEqual({ ok: false, reason: 'wrong-window' })
    expect(decide({
      type: TECH_DAY_BEFORE,
      at: new Date('2026-12-28T02:00:00Z'), // 8:00 PM CST, after the retry window
    })).toEqual({ ok: false, reason: 'wrong-window' })
    expect(decide({
      type: TECH_DAY_BEFORE,
      at: new Date('2026-12-28T00:20:00Z'),
      job: { ...job, assignedAt: '2026-12-28T00:10:00.000Z' },
    })).toEqual({ ok: false, reason: 'wrong-window' })
  })
  it('does not send a day-before email for the old date after a reschedule', () => {
    expect(decide({
      type: TECH_DAY_BEFORE,
      at: atDayBefore,
      job: { ...job, scheduledDate: '2026-12-29' },
    })).toEqual({ ok: false, reason: 'wrong-window' })
    const original = techReminderScheduleKey(job)
    const moved = techReminderScheduleKey({ ...job, scheduledDate: '2026-12-29' })
    expect(moved).not.toBe(original)
  })
  it('keeps the same slot key on a cron retry, and a new dedupe key when the tech changes', () => {
    expect(techReminderScheduleKey(job)).toBe(techReminderScheduleKey({ ...job, assigneeId: 'tech-2' }))
    expect(techReminderDedupeKey(job, TECH_DAY_BEFORE)).toEqual({
      reminder_type: TECH_DAY_BEFORE, scheduled_for: '2026-12-28T08:00', assignee_id: 'tech-1',
    })
    expect(techReminderDedupeKey({ ...job, assigneeId: 'tech-2' }, TECH_DAY_BEFORE)).toEqual({
      reminder_type: TECH_DAY_BEFORE, scheduled_for: '2026-12-28T08:00', assignee_id: 'tech-2',
    })
    expect(techReminderDedupeKey(job, TECH_DAY_BEFORE)).toEqual(techReminderDedupeKey({ ...job }, TECH_DAY_BEFORE))
    expect(techReminderDedupeKey(job, TECH_MORNING_OF)?.assignee_id).toBe('tech-1')
    expect(techReminderDedupeKey(job, TECH_1H_BEFORE)?.assignee_id).toBe('tech-1')
    expect(techReminderDedupeKey({ ...job, assigneeIds: ['tech-1', 'tech-2'] }, TECH_DAY_BEFORE, 'tech-2')).toEqual({
      reminder_type: TECH_DAY_BEFORE, scheduled_for: '2026-12-28T08:00', assignee_id: 'tech-2',
    })
  })
  it('does not owe a reminder to a tech who was removed from the job', () => {
    expect(decide({
      job: { ...job, assigneeId: 'tech-2', assigneeIds: ['tech-2'] },
      assigneeId: 'tech-1',
    })).toEqual({ ok: false, reason: 'unassigned' })
    expect(decide({
      job: { ...job, assigneeIds: ['tech-1', 'tech-2'] },
      assigneeId: 'tech-2',
    })).toEqual({ ok: true })
  })
  it('accepts 1-hour-before at 9:15 AM CST for 10 AM–12 PM and at 1:15 PM CST for 2–4 PM', () => {
    expect(decide({
      type: TECH_1H_BEFORE,
      at: new Date('2026-12-28T15:15:00Z'),
      job: { ...job, arrivalWindow: '10 AM–12 PM' },
    })).toEqual({ ok: true })
    expect(decide({
      type: TECH_1H_BEFORE,
      at: new Date('2026-12-28T19:15:00Z'),
      job: { ...job, arrivalWindow: '2–4 PM' },
    })).toEqual({ ok: true })
  })
  it('still owes a morning-of reminder after a same-day window change once the new key is used', () => {
    expect(decide({
      at: new Date('2026-12-28T16:00:00Z'),
      job: { ...job, arrivalWindow: '2–4 PM' },
    })).toEqual({ ok: true })
  })
  it.each([
    ['cancelled', { job: { ...job, status: 'cancelled' } }, 'cancelled'],
    ['completed', { job: { ...job, status: 'completed' } }, 'wrong-status'],
    ['in progress', { job: { ...job, status: 'in_progress' } }, 'wrong-status'],
    ['archived', { row: { deleted: true } }, 'job-gone'],
    ['historical', { job: { ...job, historical: { source: 'hcp' } } }, 'historical'],
    ['unassigned', { job: { ...job, assigneeId: '' } }, 'unassigned'],
    ['missing email', { assignee: { active: true, email: '' } }, 'no-email'],
    ['inactive member', { assignee: { active: false, email: 'tech@example.com' } }, 'not-active-member'],
    ['unknown member', { assignee: null }, 'not-active-member'],
  ] as const)('skips %s', (_n, o, reason) => {
    expect(decide(o as never)).toEqual({ ok: false, reason })
  })
  it('still sends when the member has an email and has never opened the app', () => {
    expect(decide({ assignee: { active: true, email: 'new-hire@example.com' } })).toEqual({ ok: true })
  })
  it.each([
    ['cancelled', { job: { ...job, status: 'cancelled' } }, 'cancelled'],
    ['completed', { job: { ...job, status: 'completed' } }, 'wrong-status'],
    ['unassigned', { job: { ...job, assigneeId: '' } }, 'unassigned'],
  ] as const)('skips day-before when %s', (_n, o, reason) => {
    expect(decide({ type: TECH_DAY_BEFORE, at: atDayBefore, ...(o as object) })).toEqual({ ok: false, reason })
  })
})

describe('settings default', () => {
  it('is on unless the company turns it off', () => {
    expect(techRemindersEnabled(undefined)).toBe(true)
    expect(techRemindersEnabled({})).toBe(true)
    expect(techRemindersEnabled({ notifyTechJobReminders: true })).toBe(true)
    expect(techRemindersEnabled({ notifyTechJobReminders: false })).toBe(false)
  })
})

describe('email body', () => {
  const origin = 'https://app.example.test'
  it('has the morning-of subject, details, tap-to-call, maps and open link', () => {
    const mail = techReminderEmail({
      type: TECH_MORNING_OF, business: 'Acme Doors', jobId: 'job 1', job, origin, assigneeName: 'Sam',
    })
    expect(mail.subject).toBe('Reminder: Pat Lee today at 8–10 AM')
    for (const part of ['Pat Lee', '8–10 AM', '1 Main St', 'Spring swap', 'Gate 12', '(555) 123-4567']) {
      expect(mail.text).toContain(part)
    }
    expect(mail.html).toContain('href="tel:')
    expect(mail.html).toContain('google.com/maps')
    expect(mail.html).toContain('Open in SquatchFlow')
    expect(mail.html).toContain('href="https://app.example.test/jobs/job%201"')
    expect(mail.html).toContain('Acme Doors')
  })
  it('has the 1-hour subject', () => {
    expect(techReminderEmail({
      type: TECH_1H_BEFORE, business: 'Acme', jobId: 'j', job, origin,
    }).subject).toBe('Starting in 1 hour: Pat Lee at 8–10 AM')
  })
  it('has the day-before subject and tomorrow heading, with the same job details', () => {
    const mail = techReminderEmail({
      type: TECH_DAY_BEFORE, business: 'Acme Doors', jobId: 'job 1', job, origin, assigneeName: 'Sam',
    })
    expect(mail.subject).toBe('Reminder: Pat Lee tomorrow at 8–10 AM')
    expect(mail.text).toContain('This job is on your schedule tomorrow.')
    expect(mail.html).toContain('This job is on your schedule tomorrow.')
    for (const part of ['Pat Lee', '8–10 AM', '1 Main St', 'Spring swap', 'Gate 12', '(555) 123-4567']) {
      expect(mail.text).toContain(part)
    }
  })
  it('says just tomorrow when the job has no arrival window', () => {
    const mail = techReminderEmail({
      type: TECH_DAY_BEFORE, business: 'Acme Doors', jobId: 'j', origin,
      job: { ...job, arrivalWindow: '' },
    })
    expect(mail.subject).toBe('Reminder: Pat Lee tomorrow')
    expect(mail.subject).not.toContain('at tomorrow')
    expect(mail.text).toContain('This job is on your schedule tomorrow.')
    expect(mail.text).not.toMatch(/at tomorrow/)
  })
  it('escapes customer and job text', () => {
    const { html } = techReminderEmail({
      type: TECH_MORNING_OF, business: 'Acme', jobId: 'j', origin,
      job: { ...job, customer: { name: 'Jo <b>Ann</b>', phone: '555' }, serviceAddress: '1 Main & Co', description: 'Fix "spring"' },
    })
    expect(html).not.toContain('<b>Ann</b>')
    expect(html).toContain('Jo &lt;b&gt;Ann&lt;/b&gt;')
    expect(html).toContain('1 Main &amp; Co')
  })
})
