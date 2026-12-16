// Scheduling after an approval. The quote is not an argument: this cannot
// rewrite an approval, a payment, or a deposit. A blank date is a skip, so
// cancelling the sheet leaves the unscheduled job the approval already made.
// Date and closed-day rules stay in the schedule sheet (#397). Callers apply
// the result only after that sheet has saved, including its Sunday confirm.
import type { Job } from './types'
import type { ScheduleRole } from './scheduleSheet'
import { scheduleAssigneeProblem, scheduleDateProblem } from './scheduleSheet'

export interface OptionalSchedule {
  scheduledDate: string
  arrivalWindow: string
  assigneeId: string
  assigneeName: string
}

/**
 * Why this schedule must not be written. Empty means the sheet's date is
 * usable and a tech is not assigning the job to someone else.
 * The sheet already asks before a closed day; this does not repeat that.
 */
export function refusalToSchedule(input: {
  date: string
  role: ScheduleRole
  userId: string
  jobAssigneeId: string
  nextAssigneeId: string
}): string {
  const dateProblem = scheduleDateProblem(true, false, input.date.trim())
  if (dateProblem) return dateProblem
  return scheduleAssigneeProblem(input.role, input.userId, input.jobAssigneeId, input.nextAssigneeId)
}

/**
 * A new job object with the date applied. Null when there is no date: the
 * caller keeps the job it already has. The input job is not mutated.
 */
export function applyOptionalSchedule(job: Job, draft: OptionalSchedule | null, now: string): Job | null {
  const date = draft?.scheduledDate?.trim() ?? ''
  if (!date) return null
  return {
    ...job,
    scheduledDate: date,
    arrivalWindow: (draft?.arrivalWindow ?? '').trim(),
    assigneeId: draft?.assigneeId ?? '',
    assigneeName: draft?.assigneeName ?? '',
    updatedAt: now,
  }
}
