import type Stripe from 'stripe'

const amountNum = (ps: { amount?: number }[] | undefined) => (ps ?? []).reduce((t, p) => t + (Number(p.amount) || 0), 0)

/** Tell the team a card payment came in (shared by both Stripe webhooks). */
export async function notifyPayment(orgId: string, invoiceId: string, outcome: string, session: Stripe.Checkout.Session, pi: string | null) {
  const { data: inv } = await adminClient().from('invoices').select('number, data').eq('org_id', orgId).eq('id', invoiceId).maybeSingle()
  if (inv) {
    const d = inv.data as { customer?: { name?: string }, total?: number }
    const who = d.customer?.name || 'A customer'
    const amount = usd((session.amount_total ?? 0) / 100)
    const left = Math.max(0, Math.round((Number((inv.data as { total?: number }).total ?? 0) - (amountNum((inv.data as { payments?: { amount?: number }[] }).payments))) * 100) / 100)
    const subject = outcome === 'paid' ? `Paid: ${who} - INV-${inv.number} - ${amount}`
      : outcome === 'partial' ? `Payment received: ${who} - INV-${inv.number} - ${amount} (balance ${usd(left)})`
      : `Check: INV-${inv.number} was paid twice`
    const inPerson = String(session.id || '').startsWith('pi_')
    const how = inPerson ? 'in person by card' : 'online by card'
    const text = outcome === 'paid' ? `${who} paid INV-${inv.number} ${how}: ${amount}.`
      : outcome === 'partial' ? `${who} paid ${amount} on INV-${inv.number} ${inPerson ? 'in person' : 'online'}. Balance: ${usd(left)}.`
      : `INV-${inv.number} was already paid; a card payment of ${amount} also came in (${pi ?? session.id}). Refund one in Stripe.`
    const html = outcome === 'paid'
      ? `<p style="margin:0 0 12px"><strong>${esc(who)}</strong> paid invoice INV-${esc(inv.number)} ${how}.</p><p style="margin:0;font-size:20px;font-weight:800;color:#0f9d6b">${esc(amount)}</p>`
      : outcome === 'partial'
      ? `<p style="margin:0 0 12px"><strong>${esc(who)}</strong> paid ${esc(amount)} on invoice INV-${esc(inv.number)} ${inPerson ? 'in person' : 'online'}.</p><p style="margin:0">Balance: <strong>${esc(usd(left))}</strong></p>`
      : `<p style="margin:0 0 12px">Invoice INV-${esc(inv.number)} (${esc(who)}) was already marked paid, and a card payment of <strong>${esc(amount)}</strong> also came in through Stripe.</p><p style="margin:0">Refund one of them in the Stripe dashboard (payment ${esc(pi ?? session.id)}).</p>`
    await notifyTeam(orgId, invoiceId, subject, html, text)
  }
}
