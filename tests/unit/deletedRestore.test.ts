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
