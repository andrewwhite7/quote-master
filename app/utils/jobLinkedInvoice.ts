// Techs never keep invoice ids or invoice rows on the device: sync strips
// both. The job screen still has to show a linked invoice for a tech who
// can already open it through "View invoice & charge card". That path is
// server-side: assigned job, then the invoice for that job. Unassigned
// techs get nothing.

import { jobHasAssignee, type JobAssigneeFields } from './jobAssignees'

export interface JobLinkedInvoiceFields extends JobAssigneeFields {
  status?: unknown
}

/** True when this tech is on the job and the job is invoiced. */
export function techMaySeeJobLinkedInvoice(
  job: JobLinkedInvoiceFields | null | undefined,
  userId: string,
): boolean {
  if (!job) return false
  if (job.status !== 'invoiced') return false
  return jobHasAssignee(job, userId)
}

/** Office links use synced records. Tech links require a successful charge lookup. */
export function linkedJobInvoice<T, U>(revenue: boolean, office: T | undefined, tech: U | undefined) {
  if (revenue) return office ? { kind: 'office' as const, invoice: office } : undefined
  return tech ? { kind: 'tech' as const, invoice: tech } : undefined
}
