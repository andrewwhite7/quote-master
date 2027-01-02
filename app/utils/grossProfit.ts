// Monthly parts cost and gross profit. Pure: no database, no Vue.
//
// Cost model (dollars, same as price):
// - Price book items store optional unit `cost`. Adding an item copies it
//   onto the quote or job line. Owners can override the line or add a
//   one-off job `partsCost`.
// - A missing cost is "not entered". Zero is entered.
// - Line parts cost is quantity × unit cost. Multi-quantity lines count.
//
// Month snapshot:
// - Jobs done: finished jobs whose completion month is the selected month.
// - Paid revenue: every payment collected in that month (same as Today
//   "Paid this month"), using the request time zone.
// - Average ticket: approved-quote ticket already computed by reports.
// - Gross profit: paid revenue minus recorded parts cost on those completed
//   jobs. When a job has no line cost, the linked approved quote's sold
//   lines are used. If no completed job has any recorded cost, gross profit
//   is null so a missing cost is never shown as 100% margin.
import { isDoneJob } from './jobs'
import { activePaymentsOf, round2 } from './payments'
import { monthKey } from './reportMetrics'

export interface CostLine {
  qty?: unknown
  cost?: unknown
}

export interface CostJob {
  id: string
  status: string
  quoteId: string | null
  completedAt: string | null
  updatedAt: string | null
  items: CostLine[]
  partsCost: number | null
  deleted?: boolean
}

export interface CostQuote {
  id: string
  optionId: string | null
  addOnIds: string[]
  options: Array<{ id: string, items: CostLine[] }>
  addOns: Array<{ id: string, cost?: unknown }>
}

export interface CostInvoice {
  payments?: Array<{ amount?: unknown, at?: unknown }>
  payment?: { amount?: unknown, at?: unknown }
  deleted?: boolean
}

export interface MonthMoney {
  jobsDone: number
  paidRevenue: number
  partsCost: number | null
  grossProfit: number | null
  jobsWithCost: number
  jobsForCost: number
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** Empty, non-finite, or negative input is not a cost. Zero is a cost. */
export function costNum(raw: string): number | undefined {
  if (raw.trim() === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return undefined
  return n
}

/** Recorded unit cost: a finite number >= 0. Missing is not entered. */
export function recordedCost(value: unknown): number | null {
  const n = finiteNumber(value)
  if (n == null || n < 0) return null
  return n
}

function qtyOf(value: unknown): number {
  const n = finiteNumber(value)
  if (n == null || n <= 0) return 0
  return n
}

/** Sum of quantity × unit cost for lines that have a recorded cost. */
export function linesPartsCost(items: unknown): { cost: number, recorded: boolean } {
  if (!Array.isArray(items)) return { cost: 0, recorded: false }
  let cost = 0
  let recorded = false
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const line = raw as CostLine
    const unit = recordedCost(line.cost)
    if (unit == null) continue
    recorded = true
    cost = round2(cost + qtyOf(line.qty) * unit)
  }
  return { cost, recorded }
}

export function quoteSoldPartsCost(quote: CostQuote | undefined): { cost: number, recorded: boolean } {
  if (!quote) return { cost: 0, recorded: false }
  const option = quote.options.find((o) => o.id === quote.optionId)
  const lines = linesPartsCost(option?.items)
  let cost = lines.cost
  let recorded = lines.recorded
  const chosen = new Set(quote.addOnIds)
  for (const addOn of quote.addOns) {
    if (!chosen.has(addOn.id)) continue
    const unit = recordedCost(addOn.cost)
    if (unit == null) continue
    recorded = true
    cost = round2(cost + unit)
  }
  return { cost, recorded }
}

/**
 * Recorded parts cost for one job. Line costs win when any line has a cost.
 * Job-level partsCost is added as one-off materials. If the job has no
 * recorded cost, the linked approved quote is used.
 */
export function jobRecordedPartsCost(job: CostJob, quote?: CostQuote): { cost: number, recorded: boolean } {
  const lines = linesPartsCost(job.items)
  const extra = recordedCost(job.partsCost)
  if (lines.recorded || extra != null) {
    return { cost: round2(lines.cost + (extra ?? 0)), recorded: true }
  }
  return quoteSoldPartsCost(quote)
}

function completionStamp(job: CostJob): string | null {
  if (job.completedAt && !Number.isNaN(Date.parse(job.completedAt))) return job.completedAt
  if (job.updatedAt && !Number.isNaN(Date.parse(job.updatedAt))) return job.updatedAt
  return null
}

function asDone(status: string): boolean {
  return isDoneJob({ status: status as 'completed' | 'invoiced' | 'paid' | 'scheduled' | 'in_progress' | 'cancelled' })
}

export function paidRevenueInMonth(invoices: CostInvoice[], month: string, timeZone: string): number {
  let total = 0
  for (const inv of invoices) {
    if (inv.deleted) continue
    const list = activePaymentsOf({
      payment: inv.payment as never,
      payments: inv.payments as never,
    })
    for (const payment of list) {
      if (!payment.at || monthKey(payment.at, timeZone) !== month) continue
      total = round2(total + (Number(payment.amount) || 0))
    }
  }
  return total
}

export function summarizeMonthMoney(input: {
  jobs: CostJob[]
  quotes?: CostQuote[]
  invoices: CostInvoice[]
  month: string
  timeZone: string
}): MonthMoney {
  const quotes = new Map((input.quotes ?? []).map((q) => [q.id, q]))
  let jobsDone = 0
  let jobsWithCost = 0
  let partsSum = 0

  for (const job of input.jobs) {
    if (job.deleted) continue
    if (!asDone(job.status)) continue
    const stamp = completionStamp(job)
    if (!stamp || monthKey(stamp, input.timeZone) !== input.month) continue
    jobsDone++
    const recorded = jobRecordedPartsCost(job, job.quoteId ? quotes.get(job.quoteId) : undefined)
    if (!recorded.recorded) continue
    jobsWithCost++
    partsSum = round2(partsSum + recorded.cost)
  }

  const paidRevenue = paidRevenueInMonth(input.invoices, input.month, input.timeZone)
  const partsCost = jobsWithCost > 0 ? partsSum : null
  return {
    jobsDone,
    paidRevenue,
    partsCost,
    grossProfit: partsCost == null ? null : round2(paidRevenue - partsCost),
    jobsWithCost,
    jobsForCost: jobsDone,
  }
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  return null
}

export function costJobsFromStored(rows: unknown): CostJob[] {
  if (!Array.isArray(rows)) return []
  const out: CostJob[] = []
  for (const raw of rows as Array<{ id?: unknown, deleted?: unknown, data?: unknown }>) {
    if (!raw || raw.deleted === true) continue
    const id = text(raw.id)
    if (!id) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    out.push({
      id,
      status: text(data.status) ?? '',
      quoteId: text(data.quoteId),
      completedAt: text(data.completedAt),
      updatedAt: text(data.updatedAt),
      items: Array.isArray(data.items) ? data.items as CostLine[] : [],
      partsCost: recordedCost(data.partsCost),
    })
  }
  return out
}

export function costQuotesFromStored(rows: unknown): CostQuote[] {
  if (!Array.isArray(rows)) return []
  const out: CostQuote[] = []
  for (const raw of rows as Array<{ id?: unknown, deleted?: unknown, data?: unknown }>) {
    if (!raw || raw.deleted === true) continue
    const id = text(raw.id)
    if (!id) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    const approval = data.approval && typeof data.approval === 'object' ? data.approval as Record<string, unknown> : null
    const options: CostQuote['options'] = []
    if (Array.isArray(data.options)) {
      for (const opt of data.options) {
        if (!opt || typeof opt !== 'object') continue
        const row = opt as { id?: unknown, items?: unknown }
        options.push({
          id: typeof row.id === 'string' ? row.id : '',
          items: Array.isArray(row.items) ? row.items as CostLine[] : [],
        })
      }
    }
    const addOns: CostQuote['addOns'] = []
    if (Array.isArray(data.addOns)) {
      for (const add of data.addOns) {
        if (!add || typeof add !== 'object') continue
        const row = add as { id?: unknown, cost?: unknown }
        addOns.push({ id: typeof row.id === 'string' ? row.id : '', cost: row.cost })
      }
    }
    const addOnIds = Array.isArray(approval?.addOnIds)
      ? approval!.addOnIds.filter((id): id is string => typeof id === 'string')
      : []
    out.push({
      id,
      optionId: approval ? text(approval.optionId) : null,
      addOnIds,
      options,
      addOns,
    })
  }
  return out
}

export function costInvoicesFromStored(rows: unknown): CostInvoice[] {
  if (!Array.isArray(rows)) return []
  const out: CostInvoice[] = []
  for (const raw of rows as Array<{ deleted?: unknown, data?: unknown }>) {
    if (!raw || raw.deleted === true) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    out.push({
      payments: Array.isArray(data.payments) ? data.payments as CostInvoice['payments'] : undefined,
      payment: data.payment && typeof data.payment === 'object' ? data.payment as CostInvoice['payment'] : undefined,
    })
  }
  return out
}

/** Drop cost, partsCost, and grossProfit from any payload a tech might see. */
export function stripCostFields<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => stripCostFields(item)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'cost' || key === 'partsCost' || key === 'grossProfit' || key === 'unitCost' || key === 'unit_cost') continue
      out[key] = stripCostFields(item)
    }
    return out as T
  }
  return value
}
