// Rules for the job-page schedule sheet. Date format matches JobForm. A date
// is required here because this sheet only schedules; JobForm can still save
// a job with no date. Closed-day copy matches JobForm. A tech may set a date
// only where tech_upsert_job already allows it: the job is unassigned or
// assigned to them, and they do not add anyone else.
import type { Role } from '~/composables/useSession'
import { jobAssigneeIds, type JobAssigneeFields } from '~/utils/jobAssignees'
import { dayLabel, isClosedDay, weekdayName } from '~/utils/jobs'

export const SCHEDULE_DATE_FORMAT = 'Enter a date like 12/31/2026 or 2026-12-31.'
export const SCHEDULE_DATE_REQUIRED = 'Pick a date.'
export const SCHEDULE_TECH_JOB = 'You can only schedule jobs assigned to you.'
export const SCHEDULE_TECH_ASSIGNEE = 'Assign this job to yourself or leave it unassigned.'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type ScheduleRole = Role | '' | undefined

type AssigneeInput = string | readonly string[] | JobAssigneeFields | null | undefined

function idsOf(value: AssigneeInput): string[] {
  if (value == null) return []
  if (typeof value === 'string') return value.trim() ? [value.trim()] : []
  if (Array.isArray(value)) return value.map((x) => String(x ?? '').trim()).filter(Boolean)
  return jobAssigneeIds(value as JobAssigneeFields)
}

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((id) => set.has(id))
}

/** Same date checks as JobForm, plus a required date for this sheet. */
export function scheduleDateProblem(committed: boolean, invalid: boolean, date: string): string {
  if (!committed || invalid) return SCHEDULE_DATE_FORMAT
  if (!date) return SCHEDULE_DATE_REQUIRED
  return ''
}

/** Ask before saving onto a closed day when the date or arrival window changed. */
export function scheduleNeedsClosedConfirm(input: {
  date: string
  window: string
  originalDate: string
  originalWindow: string
  closedDays: readonly number[]
}): boolean {
  if (!isClosedDay(input.date, input.closedDays)) return false
  return input.date !== input.originalDate || input.window.trim() !== (input.originalWindow ?? '').trim()
}

export function closedDayHeading(date: string, businessName: string): string {
  const day = weekdayName(date)
  const name = businessName.trim()
  return name ? `${name} is closed ${day}s` : `We are closed ${day}s`
}

/** The inline warning, same sentence JobForm paints into the closed-day note. */
export function closedDayNote(date: string, businessName: string): string {
  const day = weekdayName(date)
  const name = businessName.trim()
  const sentence = name ? `${name} is closed on ${day}s.` : `We are closed on ${day}s.`
  return `${dayLabel(date)} is a ${day}. ${sentence}`
}

export function canSendScheduleConfirmation(email: string): boolean {
  return EMAIL.test(email.trim())
}

/** The in-sheet checkbox sends only when it is shown and the address is usable. */
export function scheduleSendsConfirmation(email: string, want: boolean, confirmInSheet: boolean): boolean {
  return confirmInSheet && want && canSendScheduleConfirmation(email)
}

/** tech_upsert_job accepts the current row only when it is unassigned or this tech is on it. */
export function techMayOpenSchedule(role: ScheduleRole, userId: string, jobAssignees: AssigneeInput): boolean {
  if (role !== 'tech') return true
  const ids = idsOf(jobAssignees)
  return ids.length === 0 || (!!userId && ids.includes(userId))
}

/** Reject a save tech_upsert_job would refuse. Owners and admins are unchanged. */
export function scheduleAssigneeProblem(role: ScheduleRole, userId: string, jobAssignees: AssigneeInput, nextAssignees: AssigneeInput): string {
  if (role !== 'tech') return ''
  if (!techMayOpenSchedule(role, userId, jobAssignees)) return SCHEDULE_TECH_JOB
  const current = idsOf(jobAssignees)
  const next = idsOf(nextAssignees)
  if (current.length > 1) {
    return sameIds(current, next) ? '' : SCHEDULE_TECH_ASSIGNEE
  }
  if (next.some((id) => id !== userId)) return SCHEDULE_TECH_ASSIGNEE
  return ''
}

export function scheduleAssigneeChoices<T extends { userId: string }>(members: readonly T[], role: ScheduleRole, userId: string): T[] {
  if (role !== 'tech') return [...members]
  if (!userId) return []
  return members.filter((m) => m.userId === userId)
}
