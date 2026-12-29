// A job with no line items used to invoice as $0. statusOf labels a $0
// invoice Paid, so a diagnostic with no items and no payment closed as Paid
// with an issued invoice number. Warranty and free work stay allowed when
// the job has an explicit line, including a $0 line.

import type { Job, LineItem } from './types'

export const JOB_LINE_ITEMS_REQUIRED =
  'Add at least one line item before invoicing this job. A $0 line is fine for warranty or free work.'

const named = (item: Pick<LineItem, 'name'> | null | undefined) =>
  typeof item?.name === 'string' && item.name.trim() !== ''

/** True when the job has at least one named line item. Price may be $0. */
export function jobHasLineItems(job: Pick<Job, 'items'> | null | undefined): boolean {
  return Array.isArray(job?.items) && job.items.some(named)
}

/** Invoice rows use the same rule: an issued invoice needs a named line. */
export function invoiceHasLineItems(invoice: { items?: Array<Pick<LineItem, 'name'>> } | null | undefined): boolean {
  return Array.isArray(invoice?.items) && invoice.items.some(named)
}
