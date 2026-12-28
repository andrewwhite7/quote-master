// Owner reports. Pure: no database, no Vue.
//
// Definitions (also shown on /reports):
// - A quote is sent when a customer link or email went out. The send date is
//   the earlier of the first sent/emailed event and lastSentAt. "Mark sent"
//   with no link and no email has no send date, so it is not placed in a month.
// - Drafts never count. Deleted quotes never count.
// - Close rate is approved / sent for quotes whose send date is in the month.
//   Approved means that sent quote is approved now, even if the approval
//   landed in a later month. Zero sent quotes is no rate (not zero, not infinity).
//   Declined and expired are the other outcomes of that same sent group.
//   Approved wins over declined; declined wins over expired. They don't overlap.
// - Average ticket and total sold use quotes approved in the month (approval
//   time), including an in-person approval that was never sent. The amount is
//   the total stored on the approval: the chosen option plus selected add-ons,
//   which is what the app shows as the sold quote. Invoice totals and payments
//   are not used, so a deposit or a later invoice does not change the ticket.
// - Option mix is the share of those sold quotes whose chosen option tier is
//   Good, Better, or Best (exact match after trimming, ignoring case). Anything
//   else is Other. Targets are 15% Good, 74% Better, 11% Best.
// - Months are calendar months in the time zone sent with the request.
import { isExpired, isPast } from './expiry'
import { round2 } from './payments'
import type { TechScoreRow } from './techScoreboard'

export const OPTION_TARGETS = { good: 0.15, better: 0.74, best: 0.11 } as const

export type TierBucket = 'good' | 'better' | 'best' | 'other'

export interface ReportQuoteFact {
  id: string
  status: string
  createdAt: string | null
  lastSentAt: string | null
  /** '' means the field was explicitly cleared (reopened). null means it is absent. */
  declinedAt: string | null
  approvedAt: string | null
  optionId: string | null
  approvalTotal: number | null
  options: { id: string, tier: string }[]
  firstSentAt: string | null
  linkExpiresAt: string | null
  deleted?: boolean
}

export interface MixShare {
  count: number
  share: number | null
}

export interface ReportSummary {
  month: string
  timeZone: string
  sent: number
  approved: number
  declined: number
  expired: number
  open: number
  closeRate: number | null
  soldCount: number
  totalSold: number
  averageTicket: number | null
  optionMix: {
    good: MixShare
    better: MixShare
    best: MixShare
    other: MixShare
    targets: { good: number, better: number, best: number }
  }
  empty: boolean
  /** Per-tech rows for the selected month. Empty when nobody has work in range. */
  techs?: TechScoreRow[]
  /** Completed jobs whose completion date is in the selected month. */
  jobsDone?: number
  /** Payments collected in the selected month. Same definition as Today "Paid this month". */
  paidRevenue?: number
  /** Recorded parts/materials cost on completed jobs in the month. Null when none entered. */
  partsCost?: number | null
  /** Paid revenue minus recorded parts cost. Null when no costs are entered. */
  grossProfit?: number | null
  jobsWithCost?: number
  jobsForCost?: number
}

export interface StoredQuoteRow {
  id?: unknown
  status?: unknown
  deleted?: unknown
  data?: unknown
}

export interface StoredSendEvent {
  quote_id?: unknown
  type?: unknown
  at?: unknown
}

export interface StoredLinkRow {
  quote_id?: unknown
  expires_at?: unknown
}

const MONTH = /^\d{4}-\d{2}$/

export function safeTimeZone(tz: unknown, fallback = 'UTC'): string {
  if (typeof tz !== 'string' || tz.length < 1 || tz.length > 80) return fallback
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date())
    return tz
  } catch {
    return fallback
  }
}

/** Calendar month (YYYY-MM) of an instant in a time zone. */
export function monthKey(iso: string, timeZone: string): string | null {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(d)
    const year = parts.find((p) => p.type === 'year')?.value
    const month = parts.find((p) => p.type === 'month')?.value
    if (!year || !month) return null
    return `${year}-${month}`
  } catch {
    return null
  }
}

/** Current month and the 11 before it, newest first. */
export function reportMonthChoices(now: Date, timeZone: string): string[] {
  const current = monthKey(now.toISOString(), timeZone)
  if (!current) return []
  const [year, month] = current.split('-').map(Number)
  const out: string[] = []
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(year!, (month! - 1) - i, 1))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

export function isReportMonth(month: string, now: Date, timeZone: string): boolean {
  return MONTH.test(month) && reportMonthChoices(now, timeZone).includes(month)
}

export function monthLabel(month: string): string {
  if (!MONTH.test(month)) return month
  const [year, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(year!, (m ?? 1) - 1, 15, 12))
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d)
}

/** Whole percents stay "50%". A fraction shows one decimal. Missing is an em dash. */
export function formatPercent(rate: number | null): string {
  if (rate == null || !Number.isFinite(rate)) return '—'
  const rounded = Math.round(rate * 1000) / 10
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

/** "1 point under target" / "2.5 points over target". */
export function versusTarget(share: number | null, target: number): string {
  if (share == null) return 'No approved quotes'
  const pts = Math.round((share - target) * 1000) / 10
  if (pts === 0) return 'On target'
  const n = Math.abs(pts)
  const amount = Number.isInteger(n) ? String(n) : n.toFixed(1)
  const unit = n === 1 ? 'point' : 'points'
  return pts > 0 ? `${amount} ${unit} over target` : `${amount} ${unit} under target`
}

export function validDaysOf(settings: unknown): number {
  const raw = settings && typeof settings === 'object' ? (settings as { validDays?: unknown }).validDays : undefined
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN
  if (!Number.isFinite(n) || n <= 0) return 30
  return Math.min(365, Math.max(1, Math.round(n)))
}

/** Techs who open /reports go home. Owners and admins stay. */
export function techReportsRedirect(path: string, role: string | undefined | null): '/' | null {
  if (role !== 'tech') return null
  const pathOnly = path.split('?')[0] ?? path
  if (pathOnly === '/reports' || pathOnly.startsWith('/reports/')) return '/'
  return null
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  return null
}

export function earliestIso(values: Array<string | null>): string | null {
  let best: string | null = null
  let bestMs = Number.POSITIVE_INFINITY
  for (const value of values) {
    if (!value) continue
    const ms = Date.parse(value)
    if (Number.isNaN(ms) || ms >= bestMs) continue
    bestMs = ms
    best = value
  }
  return best
}

function optionList(value: unknown): { id: string, tier: string }[] {
  if (!Array.isArray(value)) return []
  const out: { id: string, tier: string }[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as { id?: unknown, tier?: unknown }
    out.push({
      id: typeof row.id === 'string' ? row.id : '',
      tier: typeof row.tier === 'string' ? row.tier : '',
    })
  }
  return out
}

/** Rows from report_quote_facts. Junk rows are dropped. */
export function toReportFacts(rows: unknown): ReportQuoteFact[] {
  if (!Array.isArray(rows)) return []
  const out: ReportQuoteFact[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const id = text(row.id)
    if (!id) continue
    out.push({
      id,
      status: text(row.status) ?? '',
      createdAt: text(row.created_at),
      lastSentAt: text(row.last_sent_at),
      declinedAt: row.declined_at === '' ? '' : text(row.declined_at),
      approvedAt: text(row.approved_at),
      optionId: text(row.option_id),
      approvalTotal: finiteNumber(row.approval_total),
      options: optionList(row.options),
      firstSentAt: text(row.first_sent_at),
      linkExpiresAt: text(row.link_expires_at),
      deleted: row.deleted === true,
    })
  }
  return out
}

/**
 * Same definitions as report_quote_facts, for the read path that uses the
 * existing quote, event, and link tables directly.
 */
export function factsFromStoredQuotes(quotes: unknown, events: unknown, links: unknown): ReportQuoteFact[] {
  const firstSent = new Map<string, string>()
  if (Array.isArray(events)) {
    for (const raw of events as StoredSendEvent[]) {
      if (!raw || (raw.type !== 'sent' && raw.type !== 'emailed')) continue
      const id = text(raw.quote_id)
      const at = text(raw.at)
      if (!id || !at || Number.isNaN(Date.parse(at))) continue
      const prev = firstSent.get(id)
      if (!prev || Date.parse(at) < Date.parse(prev)) firstSent.set(id, at)
    }
  }
  const expires = new Map<string, string | null>()
  if (Array.isArray(links)) {
    for (const raw of links as StoredLinkRow[]) {
      const id = text(raw?.quote_id)
      if (!id || expires.has(id)) continue
      expires.set(id, text(raw?.expires_at))
    }
  }
  if (!Array.isArray(quotes)) return []
  const facts: ReportQuoteFact[] = []
  for (const raw of quotes as StoredQuoteRow[]) {
    if (!raw || raw.deleted === true) continue
    const id = text(raw.id)
    if (!id) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    const status = text(raw.status) ?? text(data.status) ?? ''
    if (status === 'draft') continue
    const approval = data.approval && typeof data.approval === 'object' ? data.approval as Record<string, unknown> : null
    let declinedAt: string | null = null
    if (Object.prototype.hasOwnProperty.call(data, 'declinedAt')) {
      declinedAt = data.declinedAt === null ? '' : text(data.declinedAt)
    }
    facts.push({
      id,
      status,
      createdAt: text(data.createdAt),
      lastSentAt: text(data.lastSentAt),
      declinedAt,
      approvedAt: approval ? text(approval.at) : null,
      optionId: approval ? text(approval.optionId) : null,
      approvalTotal: approval ? finiteNumber(approval.total) : null,
      options: optionList(data.options),
      firstSentAt: firstSent.get(id) ?? null,
      linkExpiresAt: expires.has(id) ? expires.get(id) ?? null : null,
    })
  }
  return facts
}

export function isApprovedFact(q: ReportQuoteFact): boolean {
  if (q.status === 'approved') return true
  if (q.approvedAt) return true
  return !!q.optionId && q.approvalTotal != null
}

function isDeclinedFact(q: ReportQuoteFact): boolean {
  if (isApprovedFact(q)) return false
  if (q.status === 'declined') return true
  return typeof q.declinedAt === 'string' && q.declinedAt.length > 0
}

function isExpiredFact(q: ReportQuoteFact, validDays: number, now: Date): boolean {
  if (isApprovedFact(q) || isDeclinedFact(q)) return false
  if (q.linkExpiresAt) return isPast(q.linkExpiresAt, now)
  if (!q.createdAt) return false
  return isExpired(q.createdAt, validDays, now)
}

export function countsForReports(q: ReportQuoteFact): boolean {
  return !q.deleted && q.status !== 'draft' && q.id.length > 0
}

function tierBucket(q: ReportQuoteFact): TierBucket {
  const chosen = q.options.find((o) => o.id === q.optionId)
  const tier = (chosen?.tier ?? '').trim().toLowerCase()
  if (tier === 'good' || tier === 'better' || tier === 'best') return tier
  return 'other'
}

function share(count: number, total: number): MixShare {
  return { count, share: total > 0 ? count / total : null }
}

export function summarizeReports(input: {
  facts: ReportQuoteFact[]
  month: string
  timeZone: string
  validDays: number
  now?: Date
}): ReportSummary {
  const now = input.now ?? new Date()
  const zone = safeTimeZone(input.timeZone)
  let sent = 0
  let approved = 0
  let declined = 0
  let expired = 0
  let open = 0
  let soldCount = 0
  let soldSum = 0
  const tiers: Record<TierBucket, number> = { good: 0, better: 0, best: 0, other: 0 }

  for (const fact of input.facts) {
    if (!countsForReports(fact)) continue
    const sentAt = earliestIso([fact.firstSentAt, fact.lastSentAt])
    if (sentAt && monthKey(sentAt, zone) === input.month) {
      sent++
      if (isApprovedFact(fact)) approved++
      else if (isDeclinedFact(fact)) declined++
      else if (isExpiredFact(fact, input.validDays, now)) expired++
      else open++
    }
    if (!isApprovedFact(fact) || !fact.approvedAt || fact.approvalTotal == null) continue
    if (monthKey(fact.approvedAt, zone) !== input.month) continue
    soldCount++
    soldSum = round2(soldSum + fact.approvalTotal)
    tiers[tierBucket(fact)]++
  }

  return {
    month: input.month,
    timeZone: zone,
    sent,
    approved,
    declined,
    expired,
    open,
    closeRate: sent > 0 ? approved / sent : null,
    soldCount,
    totalSold: round2(soldSum),
    averageTicket: soldCount > 0 ? round2(soldSum / soldCount) : null,
    optionMix: {
      good: share(tiers.good, soldCount),
      better: share(tiers.better, soldCount),
      best: share(tiers.best, soldCount),
      other: share(tiers.other, soldCount),
      targets: { ...OPTION_TARGETS },
    },
    empty: sent === 0 && soldCount === 0,
  }
}
