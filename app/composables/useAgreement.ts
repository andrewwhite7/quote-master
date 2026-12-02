// Signed copy (PDF) for in-person approvals. Link approvals are handled by the
// server when the customer signs. After signing on the iPad, the quote has to
// upload first, then the server builds the PDF and emails it (only once; the
// server skips repeats). If there's no signal, the editor tries again later.
const key = (id: string) => `qm.agreement.${id}`

export function useAgreement() {
  const { sync } = useStore()
  const { session } = useSession()
  const api = useApi()

  const delivered = (quoteId: string) => localStorage.getItem(key(quoteId)) === '1'

  /** Never throws. Returns true once the server has it. */
  async function deliver(quoteId: string) {
    if (delivered(quoteId) || !navigator.onLine || !session.member) return false
    try {
      await sync.run()
      await api('/api/quotes/agreement', 'POST', { orgId: session.member.orgId, quoteId })
      localStorage.setItem(key(quoteId), '1')
      return true
    } catch (e) {
      console.warn('[agreement] will retry:', (e as Error).message)
      return false
    }
  }

  async function resend(quoteId: string) {
    const r = await api<{ emailed: string[] }>('/api/quotes/agreement', 'POST', { orgId: session.member!.orgId, quoteId, resend: true })
    localStorage.setItem(key(quoteId), '1')
    return r.emailed
  }

  async function open(quoteId: string) {
    const r = await api<{ url: string }>(`/api/quotes/agreement?orgId=${encodeURIComponent(session.member!.orgId)}&quoteId=${encodeURIComponent(quoteId)}`, 'GET')
    return r.url
  }

  return { deliver, resend, open }
}
