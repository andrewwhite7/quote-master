// My Day: the tech mode of Today (#148). Pure helpers so the rules are tested.
import type { Job } from './types'
import { byWindow } from './jobs'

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

/** True on iPhone, iPad and iPad-as-Mac (iPadOS reports "MacIntel" with a touch screen). */
export const isIOS = (nav: { userAgent?: string, platform?: string, maxTouchPoints?: number } | undefined = typeof navigator === 'undefined' ? undefined : navigator) =>
  !!nav && (/iPad|iPhone|iPod/.test(nav.userAgent || '') || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1))

/**
 * Directions link for the device: Apple Maps on iOS, Google Maps everywhere else
 * (Android, desktop). '' when there is no address.
 */
export const navigateUrl = (address: string, ios: boolean = isIOS()) => {
  const a = (address || '').trim()
  if (!a) return ''
  const q = encodeURIComponent(a)
  return ios ? `https://maps.apple.com/?daddr=${q}&dirflg=d` : `https://www.google.com/maps/dir/?api=1&destination=${q}`
}
