// Needs follow-up (#436). A sent quote with no approval and no decline is due
// once 2 days (48 hours) have passed since it was sent. Marking it followed
// up starts another 2 days. Snooze hides it until that time. Lost takes it
// off the list and leaves the quote sent.
//
// Opened vs never opened uses the Present link's view count and last viewed
// time, which the server already stores outside the quote body.
//
// The list is company-scoped. A quote that carries another company's id is
// dropped. Techs already sync every quote in the company (costs stripped),
// so the list shows that same set unless companyQuotes is false: then a tech
// only sees quotes they authored.

export const FOLLOW_UP_AFTER_MS = 2 * 24 * 60 * 60 * 1000
export const SNOOZE_CHOICES = [3, 7] as const

export interface FollowUpQuote {
  id: string
  orgId?: string
  /** User id of whoever wrote the quote, when the device knows it. */
  authorId?: string | null
  status?: string
  lastSentAt?: string | null
  updatedAt?: string | null
  declinedAt?: string | null
  approval?: unknown
  followedUpAt?: string | null
  snoozeUntil?: string | null
  lostAt?: string | null
}

export interface FollowUpViews {
  views?: number | null
  lastViewed?: string | null
}

export interface FollowUpViewer {
  orgId: string
  role: string
  userId: string
  /**
   * True when this person already sees every quote in the company.
   * That is the quote rule today, including for techs. False limits a tech
   * to quotes whose authorId is their user id.
   */
  companyQuotes: boolean
}

export interface FollowUpGroups<T> {
  opened: T[]
  never: T[]
}

/** Missing or true. Only an explicit false turns the list off. */
export function quoteFollowUpEnabled(settings: { quoteFollowUp?: boolean } | null | undefined): boolean {
  return settings?.quoteFollowUp !== false
}

function timeMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const n = Date.parse(value)
  return Number.isFinite(n) ? n : null
}

/** When the quote was sent. lastSentAt wins; a sent quote with only updatedAt uses that. */
export function sentAtMs(q: FollowUpQuote): number | null {
  const sent = timeMs(q.lastSentAt)
  if (sent != null) return sent
  if (q.status === 'sent') return timeMs(q.updatedAt)
  return null
}

export function followUpBucket(views: FollowUpViews | undefined): 'opened' | 'never' {
  const n = views?.views
  if (typeof n === 'number' && Number.isFinite(n) && n > 0) return 'opened'
  if (typeof views?.lastViewed === 'string' && views.lastViewed.trim()) return 'opened'
  return 'never'
}

/** Still an open sent quote: not approved, not declined, not marked lost. */
export function isOpenSent(q: FollowUpQuote): boolean {
  if (q.status !== 'sent') return false
  if (q.approval && typeof q.approval === 'object') return false
  if (typeof q.declinedAt === 'string' && q.declinedAt.length > 0) return false
  if (timeMs(q.lostAt) != null) return false
  return true
}

/** The instant it becomes due. Null when we cannot tell when it was sent. */
export function followUpDueMs(q: FollowUpQuote): number | null {
  const sent = sentAtMs(q)
  if (sent == null) return null
  let due = sent + FOLLOW_UP_AFTER_MS
  const followed = timeMs(q.followedUpAt)
  if (followed != null) due = Math.max(due, followed + FOLLOW_UP_AFTER_MS)
  const snooze = timeMs(q.snoozeUntil)
  if (snooze != null) due = Math.max(due, snooze)
  return due
}

export function needsFollowUp(q: FollowUpQuote, now: number): boolean {
  if (!Number.isFinite(now) || !isOpenSent(q)) return false
  const due = followUpDueMs(q)
  return due != null && now >= due
}

/**
 * Split the quotes this person should chase. Anything from another company
 * is left out, even when it is overdue. `enabled` false (the Settings switch)
 * returns two empty lists.
 */
export function listFollowUps<T extends FollowUpQuote>(
  quotes: readonly (T | null | undefined)[] | null | undefined,
  viewsOf: (q: T) => FollowUpViews | undefined,
  now: number,
  viewer: FollowUpViewer,
  enabled: boolean,
): FollowUpGroups<T> {
  const opened: T[] = []
  const never: T[] = []
  if (!enabled || !Array.isArray(quotes) || !Number.isFinite(now)) return { opened, never }
  const narrow = viewer.role === 'tech' && viewer.companyQuotes !== true
  for (const raw of quotes) {
    if (!raw || typeof raw !== 'object') continue
    const q = raw as T
    if (typeof q.id !== 'string' || !q.id) continue
    if (typeof q.orgId === 'string' && q.orgId.length > 0 && q.orgId !== viewer.orgId) continue
    if (narrow && q.authorId !== viewer.userId) continue
    if (!needsFollowUp(q, now)) continue
    const bucket = followUpBucket(viewsOf(q))
    ;(bucket === 'opened' ? opened : never).push(q)
  }
  const bySent = (a: T, b: T) => (sentAtMs(a) ?? 0) - (sentAtMs(b) ?? 0)
  opened.sort(bySent)
  never.sort(bySent)
  return { opened, never }
}

export function followUpWhenLabel(q: FollowUpQuote, now: number): string {
  const sent = sentAtMs(q)
  const sentDays = sent == null || !Number.isFinite(now) ? null : Math.max(0, Math.floor((now - sent) / 86_400_000))
  const sentLabel = sentDays == null ? 'Sent' : sentDays === 1 ? 'Sent 1 day ago' : `Sent ${sentDays} days ago`
  const followed = timeMs(q.followedUpAt)
  if (followed == null || !Number.isFinite(now)) return sentLabel
  const days = Math.max(0, Math.floor((now - followed) / 86_400_000))
  const followLabel = days === 1 ? 'followed up 1 day ago' : `followed up ${days} days ago`
  return `${sentLabel} · ${followLabel}`
}

export function snoozeChoiceLabel(days: number): string {
  return days === 1 ? 'Snooze 1 day' : `Snooze ${days} days`
}

export interface FollowUpMutable extends FollowUpQuote {
  status?: string
  updatedAt?: string
}

/** 3 or 7 days from now. Anything else is refused so a bad tap cannot hide a quote for an arbitrary time. */
export function snoozeUntilIso(now: number, days: number): string | null {
  if (!Number.isFinite(now) || !(SNOOZE_CHOICES as readonly number[]).includes(days)) return null
  return new Date(now + days * 86_400_000).toISOString()
}

/**
 * The customer link is behind a change they would see.
 * `updatedAt` is that content clock: the quote page stamps it when the
 * customer, options, title, note, or line breakdown change. Follow-up marks
 * must not move it. Sync conflicts use the row revision, not this field,
 * and a pull notices the mark because saving the row bumps `updated_at`.
 */
export function quoteNeedsResend(q: { status?: string, lastSentAt?: string | null, updatedAt?: string | null } | null | undefined): boolean {
  if (!q || q.status !== 'sent') return false
  const sent = timeMs(q.lastSentAt)
  const edited = timeMs(q.updatedAt)
  if (sent == null || edited == null) return false
  return edited > sent
}

/** A customer-visible edit. Marks do not call this. */
export function stampQuoteContentEdit(q: { updatedAt?: string }, now = Date.now()): void {
  if (!Number.isFinite(now)) return
  q.updatedAt = new Date(now).toISOString()
}

/**
 * Stamp a manual mark. Returns false when the action is not one we support.
 * Does not touch updatedAt: a mark is sales tracking, not a new version of
 * the quote the customer should be sent.
 */
export function applyFollowUp(q: FollowUpMutable, action: 'followed' | 'snooze' | 'lost', now: number, snoozeDays?: number): boolean {
  if (!Number.isFinite(now)) return false
  const iso = new Date(now).toISOString()
  if (action === 'followed') {
    q.followedUpAt = iso
    q.snoozeUntil = null
    q.lostAt = null
    return true
  }
  if (action === 'lost') {
    q.lostAt = iso
    return true
  }
  if (action === 'snooze') {
    const until = snoozeUntilIso(now, snoozeDays ?? 0)
    if (!until) return false
    q.snoozeUntil = until
    return true
  }
  return false
}

/**
 * A new send (the quote email path, or Mark sent) releases a snooze or a lost
 * mark. The follow-up date is left alone: the new send time is the clock.
 */
export function releaseChase(q: { snoozeUntil?: string | null, lostAt?: string | null }): void {
  q.snoozeUntil = null
  q.lostAt = null
}

/** What the server writes when it refreshes the customer link. Clears a hold. Keeps followedUpAt. */
export function withSentStamp<T extends Record<string, unknown>>(data: T, sentAt: string): T {
  return { ...data, status: 'sent', declinedAt: null, lastSentAt: sentAt, updatedAt: sentAt, snoozeUntil: null, lostAt: null }
}

/** The follow-up email went out. Record the date and restart the 2-day clock from now. */
export function recordFollowUpEmail(q: FollowUpMutable, now: number): void {
  if (!Number.isFinite(now) || q.status === 'approved') return
  const iso = new Date(now).toISOString()
  q.status = 'sent'
  q.declinedAt = null
  q.lastSentAt = iso
  q.followedUpAt = iso
  q.snoozeUntil = null
  q.lostAt = null
  q.updatedAt = iso
}
