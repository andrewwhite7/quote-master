// Open jobs on My Day: unassigned work a tech may claim. The card keeps only
// what a tech already sees on an assigned job. Prices, costs, and margins
// never leave this helper, even if the row still has them.
import { dayLabel } from './jobs'
import { jobIsUnassigned } from './jobAssignees'

const DONE = new Set(['completed', 'invoiced', 'paid', 'cancelled'])

export interface OpenJobView {
  id: string
  customerName: string
  serviceAddress: string
  when: string
  description: string
}

/** True for an unassigned job that is not finished. A blank assignee is unassigned. */
export function isOpenJob(job: { assigneeId?: unknown, assigneeIds?: unknown, status?: unknown, deleted?: unknown } | null | undefined): boolean {
  if (!job || job.deleted === true) return false
  if (!jobIsUnassigned(job)) return false
  const status = typeof job.status === 'string' ? job.status : ''
  return !DONE.has(status)
}

/**
 * Drop item price and cost keys from a list_open_jobs row.
 * The SQL helper still writes `"price": 0`; a zero left in place is still a price.
 */
export function dropOpenJobPrices(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data
  const job = { ...(data as Record<string, unknown>) }
  if (Array.isArray(job.items)) {
    job.items = job.items.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item
      const copy = { ...(item as Record<string, unknown>) }
      delete copy.price
      delete copy.cost
      delete copy.discount
      return copy
    })
  }
  return job
}

/** My Day rows from list_open_jobs. Price keys are removed before the card is built. */
export function mapOpenJobRows(rows: Array<{ id?: unknown, data?: unknown }>, today?: string): OpenJobView[] {
  const out: OpenJobView[] = []
  for (const row of rows) {
    const view = openJobView(String(row.id ?? ''), dropOpenJobPrices(row.data), today)
    if (view) out.push(view)
  }
  return out
}

/** A My Day row. Scheduled and unscheduled jobs both qualify. Money is dropped. */
export function openJobView(id: string, data: unknown, today?: string): OpenJobView | null {
  if (!id || !data || typeof data !== 'object') return null
  const job = dropOpenJobPrices(data) as Record<string, unknown>
  if (!isOpenJob({ assigneeId: job.assigneeId, assigneeIds: job.assigneeIds, status: job.status, deleted: job.deleted })) return null
  const customer = job.customer && typeof job.customer === 'object' ? job.customer as { name?: unknown } : {}
  const name = typeof customer.name === 'string' ? customer.name.trim() : ''
  const date = typeof job.scheduledDate === 'string' ? job.scheduledDate : ''
  const window = typeof job.arrivalWindow === 'string' ? job.arrivalWindow.trim() : ''
  const day = dayLabel(date, today)
  const when = window && day !== 'Not scheduled' ? `${day} · ${window}` : window ? `Not scheduled · ${window}` : day
  const description = typeof job.description === 'string' ? job.description.replace(/\s+/g, ' ').trim() : ''
  const address = typeof job.serviceAddress === 'string' ? job.serviceAddress.trim() : ''
  return {
    id,
    customerName: name || 'No name',
    serviceAddress: address,
    when,
    description,
  }
}
