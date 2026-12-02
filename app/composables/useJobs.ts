// Job actions that need the server (the booking confirmation email).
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
    await sync.run()
    const r = await api<{ to: string }>('/api/jobs/confirm', 'POST', { orgId: session.member.orgId, jobId })
    job.confirmation = { to: r.to, at: new Date().toISOString() }
    return r.to
  }

  return { sendConfirmation }
}
