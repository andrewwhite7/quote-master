import type { WebhookDeps } from './stripeWebhook'

const amountNum = (ps: { amount?: number }[] | undefined) => (ps ?? []).reduce((t, p) => t + (Number(p.amount) || 0), 0)

/** Real wiring for the webhook util: the database, the team email, the log. */
export function realWebhookDeps(): WebhookDeps {
  const db = adminClient()
  return {
    loadOrg: async (orgId) => {
      const { data } = await db.from('organizations').select('id, stripe_account_id, stripe_use_platform_account').eq('id', orgId).maybeSingle()
      return data ?? null
    },
    orgIdForAccount: async (account) => {
      const { data } = await db.from('organizations').select('id').eq('stripe_account_id', account).maybeSingle()
      return (data?.id as string | undefined) ?? null
    },
    updateOrg: async (orgId, patch) => {
      const { error } = await db.from('organizations').update(patch).eq('id', orgId)
      return { error: error?.message ?? null }
    },
    record: async (args) => {
      const { data, error } = await db.rpc('record_stripe_payment', args)
      return { outcome: (data as string | null) ?? null, error: error?.message ?? null }
    },
    afterRecorded: async (outcome, { orgId, invoiceId, session, paymentIntent: pi }) => {
      const { data: inv } = await db.from('invoices').select('number, data').eq('org_id', orgId).eq('id', invoiceId).maybeSingle()
      if (!inv) return
      const d = inv.data as { customer?: { name?: string }, total?: number, payments?: { amount?: number }[] }
      const who = d.customer?.name || 'A customer'
      const amount = usd((session.amount_total ?? 0) / 100)
      const left = Math.max(0, Math.round((Number(d.total ?? 0) - amountNum(d.payments)) * 100) / 100)
      const subject = outcome === 'paid' ? `Paid: ${who} - INV-${inv.number} - ${amount}`
        : outcome === 'partial' ? `Payment received: ${who} - INV-${inv.number} - ${amount} (balance ${usd(left)})`
        : `Check: INV-${inv.number} was paid twice`
      const text = outcome === 'paid' ? `${who} paid INV-${inv.number} online by card: ${amount}.`
        : outcome === 'partial' ? `${who} paid ${amount} on INV-${inv.number} online. Balance: ${usd(left)}.`
        : `INV-${inv.number} was already paid; a card payment of ${amount} also came in (${pi ?? session.id}). Refund one in Stripe.`
      const html = outcome === 'paid'
        ? `<p style="margin:0 0 12px"><strong>${esc(who)}</strong> paid invoice INV-${esc(inv.number)} online by card.</p><p style="margin:0;font-size:20px;font-weight:800;color:#0f9d6b">${esc(amount)}</p>`
        : outcome === 'partial'
        ? `<p style="margin:0 0 12px"><strong>${esc(who)}</strong> paid ${esc(amount)} on invoice INV-${esc(inv.number)} online.</p><p style="margin:0">Balance: <strong>${esc(usd(left))}</strong></p>`
        : `<p style="margin:0 0 12px">Invoice INV-${esc(inv.number)} (${esc(who)}) was already marked paid, and a card payment of <strong>${esc(amount)}</strong> also came in through Stripe.</p><p style="margin:0">Refund one of them in the Stripe dashboard (payment ${esc(pi ?? session.id)}).</p>`
      await notifyTeam(orgId, invoiceId, subject, html, text)
    },
    log: console,
  }
}
