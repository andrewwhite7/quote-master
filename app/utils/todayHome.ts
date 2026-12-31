// Today command center (#136). Pure helpers so the headline, quick actions,
// and attention cards are tested without rendering the page.
//
// Layout lock, from Design's references on #136:
// - Revolut home: one hero number, a row of equal round actions, then cards
//   that each carry a single action.
// - Dime insights: the number sits on the page surface (no illustrated hero),
//   with a quiet caption. Outdoor readability beats a gradient.
// Counts and routes only. No prices are computed here.
import type { Invoice, Job, Quote } from './types'
import { formatArrivalWindow } from './jobs'
import { isPaid } from './payments'

export interface TodayHero {
  /** A count from stored records. Never a price. */
  value: number
  label: string
  detail: string
  /** False on an empty day: show the words, not a giant zero. */
  showCount: boolean
}

export interface QuickAction {
  id: 'quote' | 'job' | 'payment' | 'pricebook'
  label: string
  icon: string
  to: string
}

export interface AttentionCard {
  id: 'schedule' | 'follow-up' | 'needs-follow-up' | 'tune-up'
  title: string
  detail: string
  action: string
  to: string
}

/** Non-negative whole count. Anything else (missing, NaN, negative) is 0. */
function count(n: unknown): number {
  const v = typeof n === 'number' ? n : Number.NaN
  if (!Number.isFinite(v) || v < 0) return 0
  return Math.floor(v)
}

/**
 * The one headline number.
 * Owners and admins lead with quotes waiting on the customer when there are
 * any; otherwise the day's scheduled jobs. Techs always see their day's count.
 */
export function todayHero(opts: {
  revenue: boolean
  waiting: number
  jobsToday: number
  nextWindow?: unknown
}): TodayHero {
  const waiting = count(opts.waiting)
  const jobs = count(opts.jobsToday)
  const waitingDetail = waiting === 1 ? '1 quote sent, still waiting' : `${waiting} quotes sent, still waiting`
  if (opts.revenue && waiting > 0) return { value: waiting, label: 'Waiting on customer', detail: waitingDetail, showCount: true }
  if (opts.revenue && jobs === 0) return { value: 0, label: 'All clear', detail: 'Nothing is waiting, and the day is open.', showCount: false }
  if (opts.revenue) return { value: jobs, label: 'Jobs today', detail: 'Nothing waiting on a customer.', showCount: true }
  const window = formatArrivalWindow(opts.nextWindow)
  if (jobs === 0) return { value: 0, label: 'All clear', detail: 'You’re clear for today.', showCount: false }
  return {
    value: jobs,
    label: 'Jobs today',
    detail: window ? `Next is ${window}` : 'Your list for today',
    showCount: true,
  }
}

/** Sent quotes. Reads status only — stored quotes may have no options or features. */
export function waitingQuotes(quotes: unknown): number {
  if (!Array.isArray(quotes)) return 0
  return quotes.filter((q) => !!q && typeof q === 'object' && (q as Quote).status === 'sent').length
}

const DONE_FOR_SCHEDULING = ['paid', 'cancelled']

/** Jobs with no date that still need one. Skips records that are not jobs. */
export function unscheduledJobs(jobs: unknown): Job[] {
  if (!Array.isArray(jobs)) return []
  return jobs.filter((j): j is Job => {
    if (!j || typeof j !== 'object') return false
    const job = j as Job
    if (job.scheduledDate) return false
    return !DONE_FOR_SCHEDULING.includes(job.status)
  })
}

/**
 * Invoices safe to run payment math on. A missing total becomes 0 (no invented
 * balance). Payments that are not a list, or that have no amount and date, are
 * dropped. Records that are not invoices are skipped.
 */
export function invoicesForMoney(invoices: unknown): Invoice[] {
  if (!Array.isArray(invoices)) return []
  const out: Invoice[] = []
  for (const raw of invoices) {
    if (!raw || typeof raw !== 'object') continue
    const inv = raw as Invoice
    const payments = Array.isArray(inv.payments)
      ? inv.payments.filter((p) => !!p && typeof p === 'object' && typeof p.amount === 'number' && typeof p.at === 'string')
      : []
    const legacy = inv.payment && typeof inv.payment === 'object' && typeof inv.payment.amount === 'number' && typeof inv.payment.at === 'string'
      ? inv.payment
      : undefined
    const total = typeof inv.total === 'number' && Number.isFinite(inv.total) ? inv.total : 0
    if (!payments.length && !legacy && total <= 0 && typeof inv.id !== 'string') continue
    out.push({ ...inv, total, payments, payment: legacy })
  }
  return out
}

/**
 * Invoices that can take a payment, in stored order. A record with no numeric
 * total is skipped so a missing field cannot become a made-up balance.
 */
export function payableInvoices(invoices: unknown): Invoice[] {
  return invoicesForMoney(invoices).filter((inv) => typeof inv.id === 'string' && inv.id.length > 0 && inv.total > 0 && !isPaid(inv))
}

/**
 * Round actions the role can actually open.
 * Record payment deep-links only when exactly one real unpaid invoice exists.
 */
export function quickActions(opts: { manage: boolean, revenue: boolean, unpaidIds?: unknown }): QuickAction[] {
  const actions: QuickAction[] = [
    { id: 'quote', label: 'New quote', icon: 'i-lucide-file-plus', to: '/quotes?new=1' },
    { id: 'job', label: 'New job', icon: 'i-lucide-calendar-plus', to: '/jobs/new' },
  ]
  if (opts.revenue) {
    const ids = Array.isArray(opts.unpaidIds) ? opts.unpaidIds.filter((id): id is string => typeof id === 'string' && id.length > 0) : []
    const to = ids.length === 1 ? `/invoices/${encodeURIComponent(ids[0]!)}?pay=1` : '/invoices'
    actions.push({ id: 'payment', label: 'Record payment', icon: 'i-lucide-banknote', to })
  }
  if (opts.manage) actions.push({ id: 'pricebook', label: 'Pricebook', icon: 'i-lucide-book-open', to: '/pricebook' })
  return actions
}

/** One line for the Jobs banner and the Today card. No second sentence. */
export function unscheduledNeedsLabel(n: unknown): string {
  const jobs = count(n)
  return jobs === 1 ? '1 job needs scheduling' : `${jobs} jobs need scheduling`
}

/**
 * Cards only for things that need a decision, each with one action.
 * Schedule and "quotes waiting" stay office-only so they don't push a tech's
 * Next up card down. Needs follow-up is separate: it is the 2-day list, and
 * a tech sees it for the quotes they can already open.
 */
export function attentionCards(opts: { office: boolean, unscheduled: number, waiting: number, needsFollowUp?: number, tuneUps?: number, garage?: boolean }): AttentionCard[] {
  const cards: AttentionCard[] = []
  const unscheduled = count(opts.unscheduled)
  const waiting = count(opts.waiting)
  if (opts.office && unscheduled > 0) {
    cards.push({
      id: 'schedule',
      title: unscheduledNeedsLabel(unscheduled),
      detail: 'Add a date so the work doesn’t fall through the cracks.',
      action: 'Schedule',
      to: '/jobs?filter=unscheduled',
    })
  }
  if (opts.office && waiting > 0) {
    cards.push({
      id: 'follow-up',
      title: waiting === 1 ? '1 quote waiting' : `${waiting} quotes waiting`,
      detail: 'Sent, and still waiting on the customer.',
      action: 'Follow up',
      to: '/quotes?status=sent',
    })
  }
  // Due quotes (sent 2+ days, no answer). Techs get this card too: it lists
  // the quotes they can already see. The office cards above stay office-only.
  const due = count(opts.needsFollowUp)
  if (due > 0) {
    cards.push({
      id: 'needs-follow-up',
      title: due === 1 ? '1 quote needs follow-up' : `${due} quotes need follow-up`,
      detail: 'Sent at least 2 days ago, still no answer.',
      action: 'Review',
      to: '/quotes?followUp=needs',
    })
  }
  const tuneUps = count(opts.tuneUps)
  if (opts.office && tuneUps > 0) {
    cards.push({
      id: 'tune-up',
      title: opts.garage === false
        ? (tuneUps === 1 ? '1 customer due for a visit' : `${tuneUps} customers due for a visit`)
        : (tuneUps === 1 ? '1 customer due for a tune-up' : `${tuneUps} customers due for a tune-up`),
      detail: 'Last visit is near the interval, or a warranty ends soon.',
      action: 'Review',
      to: '/tune-up',
    })
  }
  return cards
}
