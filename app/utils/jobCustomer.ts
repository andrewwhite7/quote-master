// Jobs can be created from a quote that was approved with no customer.
// Completing or invoicing that job used to snapshot an empty customer onto
// the invoice and warranty, and later attaching the customer on the job did
// not update those records. These helpers are the single rule for "this job
// has a customer", for copying that customer onto related records, and for
// repairing records that were snapshotted too early.

import type { Customer, Invoice, Job, SavedCustomer, WarrantyRecord } from './types'
import { fillBlankDetails, findCustomer, hasCustomerDetails, nameKey, pickDetails } from './customers'

export const JOB_CUSTOMER_REQUIRED = 'Add a customer before completing or invoicing this job.'

const text = (s: unknown) => (typeof s === 'string' ? s : '').trim()

const blankCustomer = (): Customer => ({ name: '', phone: '', email: '', address: '' })

/** A job may be completed or invoiced once it has a customer name or a saved customer. */
export function jobHasCustomer(job: Pick<Job, 'customer' | 'customerId'> | null | undefined): boolean {
  if (!job) return false
  if (text(job.customer?.name)) return true
  return !!text(job.customerId)
}

export function customerSnapshot(job: Pick<Job, 'customer'>): Customer {
  return pickDetails(job.customer ?? blankCustomer())
}

function sameCustomer(a: Customer | undefined, b: Customer): boolean {
  const left = pickDetails(a)
  return left.name === b.name && left.phone === b.phone && left.email === b.email && left.address === b.address
}

function nameless(customer: Customer | undefined, customerId?: string): boolean {
  return !text(customer?.name) && !text(customerId)
}

/**
 * A saved customer a job may link to. Phone or email can match, but two jobs
 * that already have different names stay separate even when they share a
 * phone. Linking must not rename the job.
 */
function findSavedCustomerForJob(customers: SavedCustomer[], details: Customer): SavedCustomer | undefined {
  const found = findCustomer(customers, details)
  if (found) return found
  // A name with no phone, email, or address does not match findCustomer,
  // which needs a shared address. Reuse the one saved customer with that
  // exact name so a retry cannot create a second record.
  if (text(details.phone) || text(details.email) || text(details.address)) return undefined
  const jobName = nameKey(details.name)
  if (!jobName) return undefined
  const named = customers.filter((c) => nameKey(c.name) === jobName)
  return named.length === 1 ? named[0] : undefined
}

/**
 * Fill a job's customer snapshot from the saved customer, and link or create
 * a saved customer when the job has a name but no id. Missing email/address
 * copy across; existing values are never overwritten. Returns true when the
 * job or the customer list changed.
 */
export function prepareJobCustomer(
  job: Job,
  customers: SavedCustomer[],
  createCustomer: (details: Customer) => SavedCustomer,
): boolean {
  let changed = false
  const snapshot = pickDetails(job.customer)
  if (!job.customer) job.customer = snapshot

  const applySaved = (saved: SavedCustomer) => {
    if (fillBlankDetails(job.customer, saved)) changed = true
    if (fillBlankDetails(saved, snapshot)) changed = true
    if (!text(job.serviceAddress) && text(job.customer.address || saved.address)) {
      job.serviceAddress = text(job.customer.address || saved.address)
      changed = true
    }
  }

  if (job.customerId) {
    const saved = customers.find((c) => c.id === job.customerId)
    if (saved) applySaved(saved)
    // A deleted customer is not in this list. Keep the id. Creating a new
    // customer here would duplicate the person still in Recently deleted.
    return changed
  }
  if (!job.customerId && (hasCustomerDetails(job.customer) || text(job.customer?.name))) {
    const details = pickDetails(job.customer)
    const found = findSavedCustomerForJob(customers, details)
    const saved = found ?? createCustomer(details)
    job.customerId = saved.id
    applySaved(saved)
    changed = true
  }
  return changed
}

export function requireJobCustomer(job: Job, customers: SavedCustomer[], createCustomer: (details: Customer) => SavedCustomer): void {
  prepareJobCustomer(job, customers, createCustomer)
  if (!jobHasCustomer(job)) throw new Error(JOB_CUSTOMER_REQUIRED)
}

/** Job-sourced warranty that still belongs to this job's customer (not transferred). */
export function warrantyFollowsJob(
  record: Pick<WarrantyRecord, 'id' | 'jobId' | 'source' | 'customerId' | 'customer'>,
  job: Pick<Job, 'id' | 'customerId'>,
  previousCustomerId?: string,
): boolean {
  if (record.jobId !== job.id) return false
  if (record.source && record.source !== 'job' && record.id !== `w_${job.id}`) return false
  const held = text(record.customerId)
  if (!held) return true
  if (held === text(job.customerId)) return true
  if (previousCustomerId && held === previousCustomerId) return true
  return nameless(record.customer, record.customerId)
}

function stampCustomer<T extends { customer: Customer, customerId?: string, updatedAt: string }>(
  record: T,
  job: Job,
  now: string,
): boolean {
  const next = customerSnapshot(job)
  const nextId = text(job.customerId) || undefined
  if (sameCustomer(record.customer, next) && text(record.customerId) === text(nextId)) return false
  record.customer = next
  if (nextId) record.customerId = nextId
  else delete record.customerId
  record.updatedAt = now
  return true
}

/**
 * Copy the job's customer onto its invoice and job warranty. Invoice money
 * fields are left alone. A warranty that was transferred to someone else is
 * left alone. `previousCustomerId` is the job's customer before this edit,
 * so a correction still follows the job.
 */
export function propagateJobCustomer(
  state: { invoices: Invoice[], warranties: WarrantyRecord[] },
  job: Job,
  previousCustomerId?: string,
  now = new Date().toISOString(),
): boolean {
  if (!jobHasCustomer(job)) return false
  let changed = false
  for (const invoice of state.invoices) {
    if (invoice.jobId !== job.id) continue
    if (stampCustomer(invoice, job, now)) changed = true
  }
  for (const record of state.warranties) {
    if (!warrantyFollowsJob(record, job, previousCustomerId)) continue
    if (stampCustomer(record, job, now)) changed = true
  }
  return changed
}

/**
 * Fill invoices and warranties whose job already has a customer. Idempotent:
 * a second pass writes nothing. Does not overwrite a transferred warranty.
 */
export function repairJobCustomers(
  state: { jobs: Job[], invoices: Invoice[], warranties: WarrantyRecord[], customers: SavedCustomer[] },
  createCustomer: (details: Customer) => SavedCustomer,
  opts: { writeDownstream?: boolean } = {},
  now = new Date().toISOString(),
): boolean {
  const writeDownstream = opts.writeDownstream !== false
  let changed = false
  for (const job of state.jobs) {
    if (prepareJobCustomer(job, state.customers, createCustomer)) {
      job.updatedAt = now
      changed = true
    }
    if (!writeDownstream || !jobHasCustomer(job)) continue
    if (propagateJobCustomer(state, job, job.customerId, now)) changed = true
  }
  return changed
}

/**
 * A customer page lists a warranty when it is linked to that customer, or
 * when it has no customer id yet and belongs to one of that customer's jobs.
 * A warranty transferred to someone else stays off the original customer's page.
 */
export function warrantyListedForCustomer(
  record: Pick<WarrantyRecord, 'customerId' | 'jobId'>,
  customerId: string,
  customerJobIds: Iterable<string>,
): boolean {
  if (text(record.customerId) === customerId) return true
  if (text(record.customerId)) return false
  const jobs = customerJobIds instanceof Set ? customerJobIds : new Set(customerJobIds)
  return !!record.jobId && jobs.has(record.jobId)
}

/** Customer shown for an invoice: its own snapshot, or the job's if that snapshot is empty. */
export function invoiceCustomer(invoice: Pick<Invoice, 'customer' | 'customerId' | 'jobId'>, job?: Pick<Job, 'customer' | 'customerId'> | null): Customer {
  if (!nameless(invoice.customer, invoice.customerId) || !job) return pickDetails(invoice.customer)
  return customerSnapshot(job)
}

/** Customer shown for a warranty: its own snapshot, or the job's if that snapshot is empty. */
export function warrantyCustomer(record: Pick<WarrantyRecord, 'customer' | 'customerId' | 'jobId'>, job?: Pick<Job, 'customer' | 'customerId'> | null): Customer {
  if (!nameless(record.customer, record.customerId) || !job) return pickDetails(record.customer)
  return customerSnapshot(job)
}
