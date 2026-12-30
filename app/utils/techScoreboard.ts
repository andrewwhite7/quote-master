// Per-tech scoreboard for /reports. Pure: no database, no Vue.
//
// Close rate matches the company-wide card: of quotes first sent this month
// and attributed to the tech, how many of those are approved now.
// Revenue and average ticket use quotes approved this month, same sold
// amount as the company card (approval total, not invoices).
// Sale credit (close rate, revenue, average ticket) comes from who closed
// the quote: approval.markedById when an owner or admin marked it won, else
// the quote creator. Job assignees never receive sale credit.
// Jobs done and average time on job use finished jobs whose completion
// month is the selected month, credited to every assigned tech. Average
// time needs both startedAt and completedAt, with completion not before
// the start.
import { formatJobDuration, isDoneJob, jobDurationMs } from './jobs'
import { round2 } from './payments'
import {
  countsForReports,
  earliestIso,
  isApprovedFact,
  monthKey,
  type ReportQuoteFact,
} from './reportMetrics'
import type { JobStatus } from './types'
import { jobAssigneeIds, jobAssigneeNames } from './jobAssignees'

export const UNASSIGNED_TECH_ID = ''
export const UNASSIGNED_TECH_NAME = 'Unassigned'

export interface ReportJobFact {
  id: string
  status: string
  quoteId: string | null
  assigneeId: string
  assigneeName: string
  assigneeIds?: string[]
  assigneeNames?: string[]
  startedAt: string | null
  completedAt: string | null
  updatedAt: string | null
  deleted?: boolean
}

export interface TechScoreRow {
  techId: string
  name: string
  sent: number
  approved: number
  closeRate: number | null
  revenue: number
  soldCount: number
  averageTicket: number | null
  jobsDone: number
  avgTimeMs: number | null
  avgTimeLabel: string
}

export interface StoredJobRow {
  id?: unknown
  deleted?: unknown
  data?: unknown
}

export interface StoredQuoteCreator {
  id?: unknown
  created_by?: unknown
  deleted?: unknown
}

export interface StoredMemberName {
  user_id?: unknown
  display_name?: unknown
}

interface Bucket {
  techId: string
  name: string
  sent: number
  approved: number
  soldCount: number
  soldSum: number
  jobsDone: number
  timeSum: number
  timeCount: number
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  return null
}

function trimId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function jobsFromStored(rows: unknown): ReportJobFact[] {
  if (!Array.isArray(rows)) return []
  const out: ReportJobFact[] = []
  for (const raw of rows as StoredJobRow[]) {
    if (!raw || raw.deleted === true) continue
    const id = text(raw.id)
    if (!id) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    out.push({
      id,
      status: text(data.status) ?? '',
      quoteId: text(data.quoteId),
      assigneeId: trimId(data.assigneeId),
      assigneeName: typeof data.assigneeName === 'string' ? data.assigneeName.trim() : '',
      assigneeIds: Array.isArray(data.assigneeIds) ? data.assigneeIds.filter((x): x is string => typeof x === 'string') : undefined,
      assigneeNames: Array.isArray(data.assigneeNames) ? data.assigneeNames.filter((x): x is string => typeof x === 'string') : undefined,
      startedAt: text(data.startedAt),
      completedAt: text(data.completedAt),
      updatedAt: text(data.updatedAt),
    })
  }
  return out
}

export function quoteCreatorsFromStored(rows: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!Array.isArray(rows)) return out
  for (const raw of rows as StoredQuoteCreator[]) {
    if (!raw || raw.deleted === true) continue
    const id = text(raw.id)
    const creator = trimId(raw.created_by)
    if (!id || !creator) continue
    out.set(id, creator)
  }
  return out
}

/**
 * Who marked the quote won, when that id was stored. Customer-accepted
 * quotes have no markedById. Older owner approvals may have a name only.
 */
export function quoteClosersFromStored(rows: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!Array.isArray(rows)) return out
  for (const raw of rows as Array<StoredQuoteCreator & { data?: unknown }>) {
    if (!raw || raw.deleted === true) continue
    const id = text(raw.id)
    if (!id) continue
    const data = raw.data && typeof raw.data === 'object' ? raw.data as Record<string, unknown> : {}
    const approval = data.approval && typeof data.approval === 'object' ? data.approval as Record<string, unknown> : null
    const closer = trimId(approval?.markedById)
    if (closer) out.set(id, closer)
  }
  return out
}

export function memberNamesFromStored(rows: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!Array.isArray(rows)) return out
  for (const raw of rows as StoredMemberName[]) {
    const id = trimId(raw?.user_id)
    const name = typeof raw?.display_name === 'string' ? raw.display_name.trim() : ''
    if (!id || !name) continue
    out.set(id, name)
  }
  return out
}

/** Sale credit: the person who closed the quote, never a job assignee. */
export function closerForQuote(
  quoteId: string,
  closers: Map<string, string>,
  creators: Map<string, string>,
): { techId: string, name: string } {
  const closer = closers.get(quoteId) ?? ''
  if (closer) return { techId: closer, name: '' }
  const creator = creators.get(quoteId) ?? ''
  if (creator) return { techId: creator, name: '' }
  return { techId: UNASSIGNED_TECH_ID, name: UNASSIGNED_TECH_NAME }
}

function displayName(techId: string, hinted: string, members: Map<string, string>): string {
  if (!techId) return UNASSIGNED_TECH_NAME
  if (hinted) return hinted
  return members.get(techId) || 'Former team member'
}

function bucketFor(map: Map<string, Bucket>, techId: string, name: string): Bucket {
  const existing = map.get(techId)
  if (existing) {
    if (!existing.name && name) existing.name = name
    return existing
  }
  const created: Bucket = {
    techId,
    name,
    sent: 0,
    approved: 0,
    soldCount: 0,
    soldSum: 0,
    jobsDone: 0,
    timeSum: 0,
    timeCount: 0,
  }
  map.set(techId, created)
  return created
}

function completionStamp(job: ReportJobFact): string | null {
  if (job.completedAt && !Number.isNaN(Date.parse(job.completedAt))) return job.completedAt
  if (job.updatedAt && !Number.isNaN(Date.parse(job.updatedAt))) return job.updatedAt
  return null
}

function asJobStatus(status: string): JobStatus | null {
  if (status === 'scheduled' || status === 'in_progress' || status === 'completed'
    || status === 'invoiced' || status === 'paid' || status === 'cancelled') return status
  return null
}

export function summarizeTechScoreboard(input: {
  facts: ReportQuoteFact[]
  jobs: ReportJobFact[]
  creators?: Map<string, string>
  closers?: Map<string, string>
  members?: Map<string, string>
  month: string
  timeZone: string
}): TechScoreRow[] {
  const creators = input.creators ?? new Map<string, string>()
  const closers = input.closers ?? new Map<string, string>()
  const members = input.members ?? new Map<string, string>()
  const buckets = new Map<string, Bucket>()

  for (const fact of input.facts) {
    if (!countsForReports(fact)) continue
    const who = closerForQuote(fact.id, closers, creators)
    const sentAt = earliestIso([fact.firstSentAt, fact.lastSentAt])
    if (sentAt && monthKey(sentAt, input.timeZone) === input.month) {
      const row = bucketFor(buckets, who.techId, who.name)
      row.sent++
      if (isApprovedFact(fact)) row.approved++
    }
    if (!isApprovedFact(fact) || !fact.approvedAt || fact.approvalTotal == null) continue
    if (monthKey(fact.approvedAt, input.timeZone) !== input.month) continue
    const row = bucketFor(buckets, who.techId, who.name)
    row.soldCount++
    row.soldSum = round2(row.soldSum + fact.approvalTotal)
  }

  for (const job of input.jobs) {
    if (job.deleted) continue
    const status = asJobStatus(job.status)
    if (!status || !isDoneJob({ status })) continue
    const stamp = completionStamp(job)
    if (!stamp || monthKey(stamp, input.timeZone) !== input.month) continue
    const ids = jobAssigneeIds(job)
    const names = jobAssigneeNames(job)
    const crew = ids.length ? ids : ['']
    crew.forEach((techId, i) => {
      const row = bucketFor(buckets, techId, names[i] || (techId ? '' : job.assigneeName))
      row.jobsDone++
      const duration = jobDurationMs({
        status,
        startedAt: job.startedAt ?? undefined,
        completedAt: job.completedAt ?? undefined,
      })
      if (duration != null) {
        row.timeSum += duration
        row.timeCount++
      }
    })
  }

  const rows: TechScoreRow[] = [...buckets.values()]
    .filter((row) => row.sent > 0 || row.soldCount > 0 || row.jobsDone > 0)
    .map((row) => {
      const avgTimeMs = row.timeCount > 0 ? row.timeSum / row.timeCount : null
      return {
        techId: row.techId,
        name: displayName(row.techId, row.name, members),
        sent: row.sent,
        approved: row.approved,
        closeRate: row.sent > 0 ? row.approved / row.sent : null,
        revenue: round2(row.soldSum),
        soldCount: row.soldCount,
        averageTicket: row.soldCount > 0 ? round2(row.soldSum / row.soldCount) : null,
        jobsDone: row.jobsDone,
        avgTimeMs,
        avgTimeLabel: formatJobDuration(avgTimeMs),
      }
    })

  rows.sort((a, b) => b.revenue - a.revenue || b.jobsDone - a.jobsDone || a.name.localeCompare(b.name))
  return rows
}
