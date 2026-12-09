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

/**
 * Dialer link; '' when there is no usable phone number. Keeps every digit (and a
 * leading +). An extension ("x123", "ext. 123", "#123", or ";ext=123") becomes a
 * comma pause then the extension, which iOS and Android dialers both honor.
 */
export const callUrl = (phone: string) => {
  const raw = (phone || '').trim()
  const m = raw.match(/(?:;\s*ext\s*=|\bext(?:ension)?\.?|\bx|#|,)\s*(\d+)\s*$/i)
  const main = m ? raw.slice(0, m.index) : raw
  const num = main.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '')
  if (!/\d/.test(num)) return ''
  return `tel:${num}${m ? `,${m[1]}` : ''}`
}

/** Text-message link for the same number (no extension); '' when there is no usable number. */
export const textUrl = (phone: string) => {
  const c = callUrl(phone)
  return c ? `sms:${c.slice(4).split(',')[0]}` : ''
}
