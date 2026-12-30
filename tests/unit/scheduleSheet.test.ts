import { describe, expect, it } from 'vitest'
import { dayLabel } from '../../app/utils/jobs'
import {
  SCHEDULE_DATE_FORMAT,
  SCHEDULE_DATE_REQUIRED,
  SCHEDULE_TECH_ASSIGNEE,
  SCHEDULE_TECH_JOB,
  canSendScheduleConfirmation,
  closedDayHeading,
  closedDayNote,
  scheduleAssigneeChoices,
  scheduleAssigneeProblem,
  scheduleDateProblem,
  scheduleNeedsClosedConfirm,
  scheduleSendsConfirmation,
  techMayOpenSchedule,
} from '../../app/utils/scheduleSheet'

const SUNDAY = '2026-12-06'
const MONDAY = '2026-12-07'
const WEDNESDAY = '2026-12-09'
const SUNDAYS = [0]

describe('scheduleDateProblem', () => {
  it('uses JobForm’s date message when the field did not commit or is invalid', () => {
    expect(scheduleDateProblem(false, false, MONDAY)).toBe(SCHEDULE_DATE_FORMAT)
    expect(scheduleDateProblem(true, true, '')).toBe(SCHEDULE_DATE_FORMAT)
    expect(SCHEDULE_DATE_FORMAT).toBe('Enter a date like 12/31/2026 or 2026-12-31.')
  })

  it('requires a date, which JobForm does not, because this sheet only schedules', () => {
    expect(scheduleDateProblem(true, false, '')).toBe(SCHEDULE_DATE_REQUIRED)
    expect(scheduleDateProblem(true, false, MONDAY)).toBe('')
  })
})

describe('scheduleNeedsClosedConfirm', () => {
  it('asks on a Sunday when the date or window changed, and not when neither did', () => {
    expect(scheduleNeedsClosedConfirm({
      date: SUNDAY, window: '8–10 AM', originalDate: '', originalWindow: '', closedDays: SUNDAYS,
    })).toBe(true)
    expect(scheduleNeedsClosedConfirm({
      date: SUNDAY, window: '2–4 PM', originalDate: SUNDAY, originalWindow: '8–10 AM', closedDays: SUNDAYS,
    })).toBe(true)
    expect(scheduleNeedsClosedConfirm({
      date: SUNDAY, window: '8–10 AM', originalDate: SUNDAY, originalWindow: '8–10 AM', closedDays: SUNDAYS,
    })).toBe(false)
  })

  it('ignores a closed day the company does not use, and honors a custom closed day', () => {
    expect(scheduleNeedsClosedConfirm({
      date: SUNDAY, window: '', originalDate: '', originalWindow: '', closedDays: [],
    })).toBe(false)
    expect(scheduleNeedsClosedConfirm({
      date: WEDNESDAY, window: '', originalDate: MONDAY, originalWindow: '', closedDays: [3],
    })).toBe(true)
    expect(scheduleNeedsClosedConfirm({
      date: MONDAY, window: '8–10 AM', originalDate: '', originalWindow: '', closedDays: SUNDAYS,
    })).toBe(false)
  })

  it('treats a whitespace-only window edit as unchanged', () => {
    expect(scheduleNeedsClosedConfirm({
      date: SUNDAY, window: ' 8–10 AM ', originalDate: SUNDAY, originalWindow: '8–10 AM', closedDays: SUNDAYS,
    })).toBe(false)
  })
})

describe('closed-day copy', () => {
  it('matches JobForm: heading without “on”, note with “on”, and a fallback with no company name', () => {
    expect(closedDayHeading(SUNDAY, 'UI Company')).toBe('UI Company is closed Sundays')
    expect(closedDayHeading(SUNDAY, '  ')).toBe('We are closed Sundays')
    expect(closedDayNote(SUNDAY, 'UI Company')).toBe(`${dayLabel(SUNDAY)} is a Sunday. UI Company is closed on Sundays.`)
    expect(closedDayNote(WEDNESDAY, '')).toBe(`${dayLabel(WEDNESDAY)} is a Wednesday. We are closed on Wednesdays.`)
  })
})

describe('confirmation email', () => {
  it('accepts a normal address and refuses a blank or incomplete one', () => {
    expect(canSendScheduleConfirmation(' jordan@example.com ')).toBe(true)
    expect(canSendScheduleConfirmation('')).toBe(false)
    expect(canSendScheduleConfirmation('not-an-email')).toBe(false)
    expect(canSendScheduleConfirmation('a@b')).toBe(false)
  })

  it('sends from the in-sheet checkbox only, so the job page can offer the email after save', () => {
    expect(scheduleSendsConfirmation('jordan@example.com', true, true)).toBe(true)
    expect(scheduleSendsConfirmation('jordan@example.com', false, true)).toBe(false)
    expect(scheduleSendsConfirmation('jordan@example.com', true, false)).toBe(false)
    expect(scheduleSendsConfirmation('nope', true, true)).toBe(false)
  })
})

describe('tech scheduling stays inside tech_upsert_job', () => {
  it('lets a tech open an unassigned job or their own, and not someone else’s', () => {
    expect(techMayOpenSchedule('tech', 'tech-1', '')).toBe(true)
    expect(techMayOpenSchedule('tech', 'tech-1', 'tech-1')).toBe(true)
    expect(techMayOpenSchedule('tech', 'tech-1', 'other')).toBe(false)
    expect(techMayOpenSchedule('tech', '', 'tech-1')).toBe(false)
  })

  it('lets owners and admins schedule any assignee', () => {
    expect(techMayOpenSchedule('owner', 'owner-1', 'other')).toBe(true)
    expect(techMayOpenSchedule('admin', 'admin-1', 'other')).toBe(true)
    expect(scheduleAssigneeProblem('owner', 'owner-1', 'other', 'someone')).toBe('')
    expect(scheduleAssigneeProblem('admin', 'admin-1', '', 'tech-1')).toBe('')
  })

  it('refuses a tech save that would assign the job to anyone else', () => {
    expect(scheduleAssigneeProblem('tech', 'tech-1', 'other', 'other')).toBe(SCHEDULE_TECH_JOB)
    expect(scheduleAssigneeProblem('tech', 'tech-1', '', 'other')).toBe(SCHEDULE_TECH_ASSIGNEE)
    expect(scheduleAssigneeProblem('tech', 'tech-1', 'tech-1', 'other')).toBe(SCHEDULE_TECH_ASSIGNEE)
    expect(scheduleAssigneeProblem('tech', 'tech-1', '', '')).toBe('')
    expect(scheduleAssigneeProblem('tech', 'tech-1', 'tech-1', 'tech-1')).toBe('')
    expect(scheduleAssigneeProblem('tech', 'tech-1', '', 'tech-1')).toBe('')
    expect(scheduleAssigneeProblem('tech', 'tech-1', 'tech-1', '')).toBe('')
  })

  it('lets a tech keep a multi-assignee crew and refuses adding or dropping people', () => {
    expect(techMayOpenSchedule('tech', 'tech-1', ['tech-1', 'tech-2'])).toBe(true)
    expect(scheduleAssigneeProblem('tech', 'tech-1', ['tech-1', 'tech-2'], ['tech-1', 'tech-2'])).toBe('')
    expect(scheduleAssigneeProblem('tech', 'tech-1', ['tech-1', 'tech-2'], ['tech-1'])).toBe(SCHEDULE_TECH_ASSIGNEE)
    expect(techMayOpenSchedule('tech', 'tech-3', ['tech-1', 'tech-2'])).toBe(false)
  })

  it('shows a tech only themselves in the assignee list', () => {
    const members = [
      { userId: 'tech-1', name: 'Tess' },
      { userId: 'owner-1', name: 'Ada' },
    ]
    expect(scheduleAssigneeChoices(members, 'tech', 'tech-1').map((m) => m.userId)).toEqual(['tech-1'])
    expect(scheduleAssigneeChoices(members, 'tech', '').map((m) => m.userId)).toEqual([])
    expect(scheduleAssigneeChoices(members, 'owner', 'owner-1').map((m) => m.userId)).toEqual(['tech-1', 'owner-1'])
  })
})
