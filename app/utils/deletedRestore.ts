// Recently deleted restore: offline guard, job/invoice relink, and timeouts.
// Timeouts abort the in-flight request. A write that already reached the
// server is reconciled on the next read so a retry cannot restore twice.

export const OFFLINE_RESTORE = "You're offline. Reconnect, then restore again."
export const RESTORE_TIMEOUT = 'Restore timed out. Try again.'
export const RESTORE_FAILED = 'Could not restore that item. Try again.'
export const LOAD_TIMEOUT = 'Could not load Recently deleted. Try again.'

export type RelinkDecision = 'link' | 'already' | 'conflict'

export function restoreErrorText(err: unknown) {
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object' && 'message' in err) return String((err as { message?: unknown }).message ?? '')
  return String(err ?? '')
}

export function isNetworkRestoreError(err: unknown) {
  const text = restoreErrorText(err)
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name ?? '') : ''
  return name === 'AbortError' || name === 'TimeoutError'
    || /failed to fetch|networkerror|load failed|network request failed|fetch failed|aborted|timed out/i.test(text)
}

export function restoreIsOffline(opts: { onLine?: boolean, syncOffline?: boolean, fetchFailed?: boolean }) {
  if (opts.onLine === false) return true
  if (opts.syncOffline) return true
  if (opts.fetchFailed) return true
  return false
}

export function restoreProblem(err: unknown, offline = false) {
  const text = restoreErrorText(err)
  if (offline || text === OFFLINE_RESTORE) return OFFLINE_RESTORE
  if (text === RESTORE_TIMEOUT || text === LOAD_TIMEOUT) return text
  if (isNetworkRestoreError(err)) return OFFLINE_RESTORE
  return text || RESTORE_FAILED
}

/** Keep an existing different invoice on the job. Same id, or no id, can be linked. */
export function jobInvoiceRelink(currentInvoiceId: string | undefined, restoringInvoiceId: string): RelinkDecision {
  if (!currentInvoiceId) return 'link'
  if (currentInvoiceId === restoringInvoiceId) return 'already'
  return 'conflict'
}

export function invoiceRelinkConflictMessage(restoredLabel: string) {
  return `${restoredLabel} restored. This job is already linked to a different invoice, so that link was left unchanged.`
}

export function withRestoreTimeout<T>(
  work: (signal: AbortSignal) => PromiseLike<T>,
  ms: number,
  offline: () => boolean,
  timeoutMessage = RESTORE_TIMEOUT,
  extra?: AbortSignal,
): Promise<T> {
  const ac = new AbortController()
  const abortFromExtra = () => ac.abort()
  if (extra?.aborted) ac.abort()
  else extra?.addEventListener('abort', abortFromExtra, { once: true })
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      extra?.removeEventListener('abort', abortFromExtra)
      fn()
    }
    const timer = setTimeout(() => {
      ac.abort()
      finish(() => reject(new Error(offline() ? OFFLINE_RESTORE : timeoutMessage)))
    }, ms)
    if (ac.signal.aborted) {
      finish(() => reject(new Error(offline() ? OFFLINE_RESTORE : timeoutMessage)))
      return
    }
    Promise.resolve(work(ac.signal)).then(
      (value) => finish(() => resolve(value)),
      (err) => finish(() => reject(ac.signal.aborted ? new Error(offline() ? OFFLINE_RESTORE : timeoutMessage) : err)),
    )
  })
}

export function restoreLanded(deleted: boolean | null | undefined) {
  return deleted === false
}

/** A job restore is finished only when the job is back and any invoice deleted with it is back too. */
export function jobInvoiceRestoreComplete(opts: {
  jobDeleted: boolean | null | undefined
  invoiceDeleted?: boolean | null
  invoiceMustReturn: boolean
}) {
  if (!restoreLanded(opts.jobDeleted)) return false
  if (opts.invoiceMustReturn && !restoreLanded(opts.invoiceDeleted)) return false
  return true
}
