import { describe, expect, it, vi } from 'vitest'
import {
  LOAD_TIMEOUT,
  OFFLINE_RESTORE,
  RESTORE_TIMEOUT,
  invoiceRelinkConflictMessage,
  jobInvoiceRelink,
  jobInvoiceRestoreComplete,
  restoreIsOffline,
  restoreLanded,
  restoreProblem,
  withRestoreTimeout,
} from '../../app/utils/deletedRestore'
import {
  reconcileRestoredJob,
  relinkRestoredInvoice,
  settleRestoredJob,
  type InvoiceSettleState,
  type JobLinkRow,
} from '../../app/utils/deletedSettle'

describe('Recently deleted restore guards (#597)', () => {
  it('treats the device as offline from the browser, sync, or a failed fetch flag', () => {
    expect(restoreIsOffline({ onLine: false })).toBe(true)
    expect(restoreIsOffline({ onLine: true, syncOffline: true })).toBe(true)
    expect(restoreIsOffline({ onLine: true, fetchFailed: true })).toBe(true)
    expect(restoreIsOffline({ onLine: true })).toBe(false)
  })

  it('shows the reconnect message immediately instead of a timeout or raw fetch error', () => {
    expect(restoreProblem(new TypeError('Failed to fetch'))).toBe(OFFLINE_RESTORE)
    expect(restoreProblem(new Error('Restore timed out. Try again.'), true)).toBe(OFFLINE_RESTORE)
    expect(restoreProblem(new Error(RESTORE_TIMEOUT))).toBe(RESTORE_TIMEOUT)
    expect(restoreProblem(new Error(LOAD_TIMEOUT))).toBe(LOAD_TIMEOUT)
  })

  it('does not overwrite a job that already points at a different invoice', () => {
    expect(jobInvoiceRelink(undefined, 'inv-a')).toBe('link')
    expect(jobInvoiceRelink('inv-a', 'inv-a')).toBe('already')
    expect(jobInvoiceRelink('inv-b', 'inv-a')).toBe('conflict')
    expect(invoiceRelinkConflictMessage('INV-12')).toContain('already linked to a different invoice')
  })

  it('aborts the underlying restore when the wait times out', async () => {
    vi.useFakeTimers()
    let aborted = false
    const pending = withRestoreTimeout((signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      })
    }), 8000, () => false)
    const assertion = expect(pending).rejects.toThrow(RESTORE_TIMEOUT)
    await vi.advanceTimersByTimeAsync(8000)
    await assertion
    expect(aborted).toBe(true)
    vi.useRealTimers()
  })

  it('treats a row that is no longer deleted as a finished restore', () => {
    expect(restoreLanded(false)).toBe(true)
    expect(restoreLanded(true)).toBe(false)
    expect(restoreLanded(undefined)).toBe(false)
  })

  it('does not treat a job restore as finished while its invoice is still deleted', () => {
    expect(jobInvoiceRestoreComplete({ jobDeleted: false, invoiceDeleted: true, invoiceMustReturn: true })).toBe(false)
    expect(jobInvoiceRestoreComplete({ jobDeleted: false, invoiceDeleted: false, invoiceMustReturn: true })).toBe(true)
    expect(jobInvoiceRestoreComplete({ jobDeleted: false, invoiceDeleted: true, invoiceMustReturn: false })).toBe(true)
  })

  it('restores a linked invoice that is still deleted and reports success only after both are back', async () => {
    const jobAt = '2026-12-30T12:00:00.000Z'
    const invoiceAt = '2026-12-30T12:00:02.000Z'
    let invoiceDeleted = true
    let successAfterInvoice = false
    const store = {
      jobDeleted: async () => false,
      invoiceState: async (): Promise<InvoiceSettleState> => ({ deleted: invoiceDeleted, updated_at: invoiceAt }),
      restoreInvoice: async () => {
        expect(invoiceDeleted).toBe(true)
        invoiceDeleted = false
      },
    }
    const row = { id: 'job-1', updated_at: jobAt, data: { invoiceId: 'inv-1' } }
    const done = await settleRestoredJob(store, row)
    successAfterInvoice = done && invoiceDeleted === false
    expect(done).toBe(true)
    expect(successAfterInvoice).toBe(true)

    invoiceDeleted = true
    const stuck = {
      ...store,
      restoreInvoice: async () => {},
    }
    expect(await settleRestoredJob(stuck, row)).toBe(false)
  })

  it('surfaces a failed invoice restore, reports no success, and restores it once on retry', async () => {
    const jobAt = '2026-12-30T12:00:00.000Z'
    const invoiceAt = '2026-12-30T12:00:02.000Z'
    let invoiceDeleted = true
    let restores = 0
    let failNext = true
    const store = {
      jobDeleted: async () => false,
      invoiceState: async (): Promise<InvoiceSettleState> => ({ deleted: invoiceDeleted, updated_at: invoiceAt }),
      restoreInvoice: async () => {
        restores += 1
        if (failNext) throw new Error('Could not restore that item. Try again.')
        invoiceDeleted = false
      },
    }
    const row = { id: 'job-1', updated_at: jobAt, data: { invoiceId: 'inv-1' } }

    await expect(settleRestoredJob(store, row)).rejects.toThrow('Could not restore that item. Try again.')
    expect(await reconcileRestoredJob(store, row)).toBe(false)
    expect(invoiceDeleted).toBe(true)
    expect(restores).toBe(2)

    failNext = false
    expect(await settleRestoredJob(store, row)).toBe(true)
    expect(invoiceDeleted).toBe(false)
    expect(restores).toBe(3)

    expect(await settleRestoredJob(store, row)).toBe(true)
    expect(restores).toBe(3)
  })

  it('leaves a job alone when it is already linked to a different invoice', async () => {
    const job: JobLinkRow = { deleted: false, data: { invoiceId: 'inv-b', status: 'invoiced' } }
    let writes = 0
    const decision = await relinkRestoredInvoice({
      readJob: async () => job,
      writeJobLink: async () => { writes += 1 },
    }, 'job-1', 'inv-a')
    expect(decision).toBe('conflict')
    expect(writes).toBe(0)
    expect(job?.data?.invoiceId).toBe('inv-b')
  })

  it('aborts the underlying restore when the page abort signal fires', async () => {
    const extra = new AbortController()
    let aborted = false
    const pending = withRestoreTimeout((signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      })
    }), 8000, () => false, RESTORE_TIMEOUT, extra.signal)
    extra.abort()
    await expect(pending).rejects.toThrow(RESTORE_TIMEOUT)
    expect(aborted).toBe(true)
  })
})
