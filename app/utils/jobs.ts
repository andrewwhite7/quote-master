import type { Invoice, Job, JobStatus, PaymentMethod } from './types'
import { itemsTotal } from './helpers'

/** The normal flow, in order. Cancelled is separate. */
export const JOB_FLOW: JobStatus[] = ['scheduled', 'in_progress', 'completed', 'invoiced', 'paid']

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  scheduled: 'Scheduled',
  in_progress: 'In Progress',
  completed: 'Completed',
  invoiced: 'Invoiced',
  paid: 'Paid',
  cancelled: 'Cancelled',
}

export const PAYMENT_METHODS: Array<{ id: PaymentMethod, label: string }> = [
  { id: 'card', label: 'Card' },
  { id: 'cash', label: 'Cash' },
  { id: 'check', label: 'Check' },
  { id: 'zelle', label: 'Zelle' },
  { id: 'venmo', label: 'Venmo' },
]
export const methodLabel = (m: PaymentMethod) => PAYMENT_METHODS.find((x) => x.id === m)?.label ?? m

export const ARRIVAL_WINDOWS = ['8–10 AM', '10 AM–12 PM', '12–2 PM', '2–4 PM', '4–6 PM']

export const jobTotal = (j: Pick<Job, 'items'>) => itemsTotal(j.items)

/** YYYY-MM-DD for a date in this device's time zone. */
export function dayKey(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** A YYYY-MM-DD string as a local date (never shifted by time zone). */
export function fromDayKey(key: string) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y!, (m ?? 1) - 1, d ?? 1)
}

export const isValidDay = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(key) && !Number.isNaN(fromDayKey(key).getTime())

/** True Safe is closed on Sundays. */
export const isSunday = (key: string) => isValidDay(key) && fromDayKey(key).getDay() === 0

export function dayLabel(key: string, today = dayKey()) {
  if (!key) return 'Not scheduled'
  if (key === today) return 'Today'
  const t = fromDayKey(today)
  const tomorrow = new Date(t); tomorrow.setDate(t.getDate() + 1)
  const yesterday = new Date(t); yesterday.setDate(t.getDate() - 1)
  if (key === dayKey(tomorrow)) return 'Tomorrow'
  if (key === dayKey(yesterday)) return 'Yesterday'
  const d = fromDayKey(key)
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) })
}

/** Rough start time of an arrival window, for sorting a day's jobs. */
export function windowStart(w: string) {
  const m = w.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i)
  if (!m) return 24 * 60
  let h = Number(m[1]) % 12
  const ampm = (m[3] ?? w.match(/am|pm/i)?.[0] ?? '').toLowerCase()
  if (ampm === 'pm') h += 12
  else if (!ampm && h < 7) h += 12 // "1–3" means afternoon
  return h * 60 + Number(m[2] ?? 0)
}

export const byWindow = (a: Job, b: Job) => windowStart(a.arrivalWindow) - windowStart(b.arrivalWindow)

export interface JobGroup { key: string, label: string, jobs: Job[] }

/**
 * Today first, then upcoming days in order, then jobs with no date, then
 * earlier days (most recent first).
 */
export function groupJobs(jobs: Job[], today = dayKey()): JobGroup[] {
  const byDay = new Map<string, Job[]>()
  for (const j of jobs) {
    const k = isValidDay(j.scheduledDate) ? j.scheduledDate : ''
    if (!byDay.has(k)) byDay.set(k, [])
    byDay.get(k)!.push(j)
  }
  const keys = [...byDay.keys()]
  const upcoming = keys.filter((k) => k && k > today).sort()
  const earlier = keys.filter((k) => k && k < today).sort().reverse()
  const order = [...(byDay.has(today) ? [today] : []), ...upcoming, ...(byDay.has('') ? [''] : []), ...earlier]
  return order.map((k) => ({ key: k || 'none', label: dayLabel(k, today), jobs: byDay.get(k)!.sort(byWindow) }))
}

/**
 * Money collected in the month containing `now` (local time): the sum of every
 * paid invoice's payment in that month. Every payment counts once; nothing
 * here depends on quotes or on which device recorded it.
 */
export function paidInMonth(invoices: Invoice[], now = new Date()) {
  let total = 0
  let count = 0
  for (const inv of invoices) {
    const p = inv.payment
    if (inv.status !== 'paid' || !p) continue
    const d = new Date(p.at)
    if (d.getFullYear() !== now.getFullYear() || d.getMonth() !== now.getMonth()) continue
    total += Number(p.amount) || 0
    count++
  }
  return { total: Math.round(total * 100) / 100, count }
}

export function unpaidTotals(invoices: Invoice[]) {
  const open = invoices.filter((i) => i.status === 'unpaid')
  return { total: open.reduce((s, i) => s + i.total, 0), count: open.length }
}

export const invoiceLabel = (n: number) => `INV-${n}`
