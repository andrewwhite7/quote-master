// My Day: the tech mode of Today (#148). Pure helpers so the rules are tested.
import type { Job } from './types'
import { windowStart } from './jobs'

/** Statuses that are done with for the day, so never "next up". */
const FINISHED = ['completed', 'invoiced', 'paid', 'cancelled']

/** Assignee id as stored. Missing or blank means unassigned. Never a display name. */
function assigneeKey(j: Job): string {
  const id = (j as { assigneeId?: unknown }).assigneeId
  return typeof id === 'string' ? id.trim() : ''
}

function windowText(w: unknown): string {
  return typeof w === 'string' ? w : ''
}

/**
 * Today's jobs, in arrival-window order. With `mineOnly`, only jobs assigned to
 * `userId` (matched by id, never by name). `includeUnassigned` also keeps the
 * dispatch pool (blank assignee id) — the tech rule, matching tech_job_rows.
 * Cancelled jobs are always left out. A missing list, or a record with no
 * arrival window, does not throw.
 */
export function todaysJobsFor(jobs: Job[] | null | undefined, today: string, opts: { mineOnly: boolean, userId?: string, includeUnassigned?: boolean }): Job[] {
  const list = Array.isArray(jobs) ? jobs : []
  return list
    .filter((j) => !!j && j.scheduledDate === today && j.status !== 'cancelled')
    .filter((j) => {
      if (!opts.mineOnly) return true
      // No signed-in id: show nothing. An empty id must not match unassigned jobs.
      if (!opts.userId) return false
      const id = assigneeKey(j)
      if (id && id === opts.userId) return true
      return !!opts.includeUnassigned && !id
    })
    .sort((a, b) => windowStart(windowText(a.arrivalWindow)) - windowStart(windowText(b.arrivalWindow)))
}

/** The first job (already in time order) that isn't completed, invoiced, paid or cancelled. */
export const nextUpJob = (jobs: Job[] | null | undefined): Job | undefined =>
  (Array.isArray(jobs) ? jobs : []).find((j) => !!j && !FINISHED.includes(j.status))

/** True on iPhone, iPad and iPad-as-Mac (iPadOS reports "MacIntel" with a touch screen). */
export const isIOS = (nav: { userAgent?: string, platform?: string, maxTouchPoints?: number } | undefined = typeof navigator === 'undefined' ? undefined : navigator) =>
  !!nav && (/iPad|iPhone|iPod/.test(nav.userAgent || '') || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1))

/**
 * Directions link for the device: Apple Maps on iOS, Google Maps everywhere else
 * (Android, desktop). '' when there is no address.
 */
export const navigateUrl = (address: unknown, ios: boolean = isIOS()) => {
  const a = (typeof address === 'string' ? address : '').trim()
  if (!a) return ''
  const q = encodeURIComponent(a)
  return ios ? `https://maps.apple.com/?daddr=${q}&dirflg=d` : `https://www.google.com/maps/dir/?api=1&destination=${q}`
}
