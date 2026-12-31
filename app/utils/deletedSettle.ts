// Half-restore reconcile for Recently deleted. The page supplies the reads
// and writes. Success waits until the job and any invoice deleted with it
// are both back. A retry reads the server again and does not restore twice.
import { invoiceDeletedWithJob } from './jobs'
import {
  jobInvoiceRelink,
  jobInvoiceRestoreComplete,
  restoreLanded,
  type RelinkDecision,
} from './deletedRestore'

export type JobSettleRow = {
  id: string
  updated_at: string
  data: { invoiceId?: string }
}

export type InvoiceSettleState = { deleted?: boolean, updated_at?: string } | null

export type JobSettleStore = {
  jobDeleted(id: string, signal?: AbortSignal): Promise<boolean | null | undefined>
  invoiceState(invoiceId: string, signal?: AbortSignal): Promise<InvoiceSettleState>
  restoreInvoice(invoiceId: string, signal?: AbortSignal): Promise<void>
}

export type JobLinkRow = {
  deleted?: boolean
  data?: { invoiceId?: string, status?: string, updatedAt?: string }
} | null

export type JobLinkStore = {
  readJob(jobId: string, signal?: AbortSignal): Promise<JobLinkRow>
  writeJobLink(jobId: string, data: { invoiceId?: string, status?: string, updatedAt?: string }, signal?: AbortSignal): Promise<void>
}

/**
 * Finish a job restore that may have stopped after the job came back.
 * If the linked invoice was deleted with the job and is still deleted, restore it.
 * Report complete only after the next read shows both rows restored.
 */
export async function settleRestoredJob(store: JobSettleStore, row: JobSettleRow, signal?: AbortSignal) {
  const jobDeleted = await store.jobDeleted(row.id, signal)
  const invoiceId = row.data.invoiceId
  let invoice = invoiceId ? await store.invoiceState(invoiceId, signal) : null
  const invoiceMustReturn = !!(invoice?.deleted && invoiceDeletedWithJob(row.updated_at, invoice.updated_at || ''))
  if (restoreLanded(jobDeleted) && invoiceMustReturn && invoiceId) {
    await store.restoreInvoice(invoiceId, signal)
    invoice = await store.invoiceState(invoiceId, signal)
  }
  return jobInvoiceRestoreComplete({
    jobDeleted,
    invoiceDeleted: invoice?.deleted,
    invoiceMustReturn,
  })
}

/** Next read after a failed restore. A thrown read or write is not success. */
export async function reconcileRestoredJob(store: JobSettleStore, row: JobSettleRow, signal?: AbortSignal) {
  try {
    return await settleRestoredJob(store, row, signal)
  } catch {
    return false
  }
}

/** Link a restored invoice only when the job has no invoice, or already has this one. */
export async function relinkRestoredInvoice(
  store: JobLinkStore,
  jobId: string,
  invoiceId: string,
  invoiceStatus?: string,
  signal?: AbortSignal,
): Promise<RelinkDecision | 'missing'> {
  const row = await store.readJob(jobId, signal)
  if (!row?.data || row.deleted) return 'missing'
  const decision = jobInvoiceRelink(row.data.invoiceId, invoiceId)
  if (decision === 'conflict') return decision
  const status = invoiceStatus === 'paid' ? 'paid' : 'invoiced'
  if (decision === 'link') {
    await store.writeJobLink(jobId, { ...row.data, invoiceId, status, updatedAt: new Date().toISOString() }, signal)
  }
  return decision
}
