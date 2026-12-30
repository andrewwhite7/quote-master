// Tech "My month" totals. Pure: no database, no Vue.
// Only the signed-in tech's assigned jobs and the invoices on those jobs.
// Never company totals, other techs, parts cost, or profit.
import { isDoneJob } from './jobs'
import { jobHasAssignee } from './jobAssignees'
import { round2 } from './payments'
import { monthKey } from './reportMetrics'

export interface MyMonthJob {
  id: string
  status: string
  assigneeId: string
  assigneeIds?: string[]
  completedAt: string | null
  updatedAt: string | null
  deleted?: boolean
}

export interface MyMonthInvoice {
  jobId: string
  total: number
  createdAt: string | null
  deleted?: boolean
}

export interface MyMonthSummary {
  month: string
  timeZone: string
  jobsDone: number
  invoiced: number
}

function completionStamp(job: MyMonthJob): string | null {
  if (job.completedAt && !Number.isNaN(Date.parse(job.completedAt))) return job.completedAt
  if (job.updatedAt && !Number.isNaN(Date.parse(job.updatedAt))) return job.updatedAt
  return null
}

export function summarizeMyMonth(input: {
  jobs: MyMonthJob[]
  invoices: MyMonthInvoice[]
  techId: string
  month: string
  timeZone: string
}): MyMonthSummary {
  const mine = new Set<string>()
  let jobsDone = 0
  for (const job of input.jobs) {
    if (job.deleted) continue
    if (!jobHasAssignee(job, input.techId)) continue
    mine.add(job.id)
    if (!isDoneJob({ status: job.status as 'completed' })) continue
    const stamp = completionStamp(job)
    if (!stamp || monthKey(stamp, input.timeZone) !== input.month) continue
    jobsDone++
  }

  let invoiced = 0
  for (const inv of input.invoices) {
    if (inv.deleted) continue
    if (!mine.has(inv.jobId)) continue
    if (!inv.createdAt || monthKey(inv.createdAt, input.timeZone) !== input.month) continue
    invoiced = round2(invoiced + (Number(inv.total) || 0))
  }

  return { month: input.month, timeZone: input.timeZone, jobsDone, invoiced }
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  return null
}

export function myMonthJobsFromStored(rows: unknown): MyMonthJob[] {
  if (!Array.isArray(rows)) return []
  const out: MyMonthJob[] = []
  for (const raw of rows as Array<{ id?: unknown, deleted?: unknown, data?: unknown }>) {
    if (!raw || raw.deleted === true) continue
    const id = text(raw.id)
    if (!id) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    out.push({
      id,
      status: text(data.status) ?? '',
      assigneeId: typeof data.assigneeId === 'string' ? data.assigneeId.trim() : '',
      assigneeIds: Array.isArray(data.assigneeIds) ? data.assigneeIds.filter((x): x is string => typeof x === 'string') : undefined,
      completedAt: text(data.completedAt),
      updatedAt: text(data.updatedAt),
    })
  }
  return out
}

export function myMonthInvoicesFromStored(rows: unknown): MyMonthInvoice[] {
  if (!Array.isArray(rows)) return []
  const out: MyMonthInvoice[] = []
  for (const raw of rows as Array<{ deleted?: unknown, data?: unknown }>) {
    if (!raw || raw.deleted === true) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    const jobId = text(data.jobId)
    if (!jobId) continue
    const total = typeof data.total === 'number' ? data.total : Number(data.total)
    out.push({
      jobId,
      total: Number.isFinite(total) ? total : 0,
      createdAt: text(data.createdAt),
    })
  }
  return out
}
