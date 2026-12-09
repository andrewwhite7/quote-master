// My Day: the tech mode of Today (#148). Pure helpers so the rules are tested.
import type { Job } from './types'
import { byWindow } from './jobs'
import { digits } from './customers'

/** Statuses that are done with for the day, so never "next up". */
const FINISHED = ['completed', 'invoiced', 'paid', 'cancelled']

/**
 * Today's jobs, in arrival-window order. With `mineOnly`, only jobs assigned to
 * `userId` (matched by id, never by name). Cancelled jobs are always left out.
 */
export function todaysJobsFor(jobs: Job[], today: string, opts: { mineOnly: boolean, userId?: string }): Job[] {
  return jobs
    .filter((j) => j.scheduledDate === today && j.status !== 'cancelled')
    .filter((j) => !opts.mineOnly || (!!opts.userId && j.assigneeId === opts.userId))
    .sort(byWindow)
}

/** The first job (already in time order) that isn't completed, invoiced, paid or cancelled. */
export const nextUpJob = (jobs: Job[]): Job | undefined => jobs.find((j) => !FINISHED.includes(j.status))

/** Maps link for the device's maps app; '' when there is no address. */
export const navigateUrl = (address: string) => {
  const a = (address || '').trim()
  return a ? `https://maps.apple.com/?q=${encodeURIComponent(a)}` : ''
}

/** Dialer link; '' when there is no usable phone number. */
export const callUrl = (phone: string) => {
  const d = digits(phone)
  return d ? `tel:${d}` : ''
}
