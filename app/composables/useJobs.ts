// Job actions that need the server (the booking confirmation email).
import type { ConfirmationResult } from '~/utils/types'
import { confirmationDue, confirmationLabel } from '~/utils/jobs'

/** Jobs whose confirmation is being sent right now (module-wide: one send per job). */
const sending = new Set<string>()
const SYNC_WAIT_MS = 20_000
const RETRYABLE = /No signal|Still saving|hasn’t finished saving/

export type ConfirmOutcome =
  | ConfirmationResult
  | { status: 'queued', message: string }
  | { status: 'failed', message: string }
  | { status: 'none' }

export function confirmationMessage(result: ConfirmationResult) {
  const label = confirmationLabel(result)
  if (result.status === 'skipped') return `${label} · ${result.reason}`
  return result.status === 'sent' ? `${label} to ${result.to}` : label
}

export function useJobs() {
  const { state, sync } = useStore()
  const { session } = useSession()
  const api = useApi()

  /**
   * Email the customer their date, arrival window and address. The job is
   * uploaded first; the server reads it from the database, not from here.
   * Throws a message fit to show.
   */
  async function sendConfirmation(jobId: string) {
    const job = state.jobs.find((j) => j.id === jobId)
    if (!job || !session.member) throw new Error('Job not found')
    if (!navigator.onLine) throw new Error('No signal. Send it from the job when you’re back online.')
    // A sync that never finishes must not leave the person with no toast at all.
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Still saving. The confirmation will send once the job has saved.')), SYNC_WAIT_MS) })
    try { await Promise.race([sync.run(), timedOut]) } finally { clearTimeout(timer) }
    const r = await api<ConfirmationResult>('/api/jobs/confirm', 'POST', { orgId: session.member.orgId, jobId })
    job.confirmation = { ...r, at: new Date().toISOString() }
    delete job.confirmRequested // answered: this request is never sent again
    job.updatedAt = job.confirmation.at // so the record uploads
    return r
  }

  /** Ask for a confirmation once the schedule is saved. Kept on the job, so it survives offline and reloads. */
  function requestConfirmation(jobId: string) {
    const job = state.jobs.find((j) => j.id === jobId)
    if (!job) return
    job.confirmRequested = new Date().toISOString()
    job.updatedAt = job.confirmRequested
  }

  /**
   * Send the confirmation the person asked for, once. Offline or still saving
   * keeps the request for the next sync; a refusal from the server ends it,
   * with the reason.
   */
  async function deliverRequested(jobId: string): Promise<ConfirmOutcome> {
    const job = state.jobs.find((j) => j.id === jobId)
    if (!job || !confirmationDue(job) || sending.has(jobId)) return { status: 'none' }
    sending.add(jobId)
    try {
      return await sendConfirmation(jobId)
    } catch (e) {
      const message = (e as Error).message || 'Couldn’t send the confirmation'
      if (RETRYABLE.test(message) || !navigator.onLine) return { status: 'queued', message }
      delete job.confirmRequested
      return { status: 'failed', message }
    } finally { sending.delete(jobId) }
  }

  /** After a sync or reconnect: send whatever was queued. */
  async function flushConfirmations() {
    const out: Array<{ jobId: string, outcome: ConfirmOutcome }> = []
    for (const j of state.jobs.filter(confirmationDue)) out.push({ jobId: j.id, outcome: await deliverRequested(j.id) })
    return out
  }

  return { sendConfirmation, requestConfirmation, deliverRequested, flushConfirmations }
}
