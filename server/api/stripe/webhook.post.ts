import process from 'node:process'
import type Stripe from 'stripe'
import { verifyStripeWebhookEvent } from '../../utils/billingSignature'

const amountNum = (ps: { amount?: number }[] | undefined) => (ps ?? []).reduce((t, p) => t + (Number(p.amount) || 0), 0)

// Stripe → us. The only place an invoice becomes paid by card, and the only
// place a company subscription changes status.
//
// Invoice payments act on checkout.session.completed (mode "payment", with
// payment_status "paid"). The customer's return to the pay page proves
// nothing. Company subscriptions act on checkout.session.completed (mode
// "subscription"), customer.subscription.created/updated/deleted, and
// invoice.payment_failed for a subscription invoice.
//
// Safe to receive twice: both paths remember the event id and skip a replay.
export default defineEventHandler(async (event) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secret || !stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Stripe is not set up' })
  const signature = getHeader(event, 'stripe-signature')
  const raw = await readRawBody(event, false)
  if (!signature || !raw) throw createError({ statusCode: 400, statusMessage: 'Missing signature' })

  let evt: Stripe.Event
  try {
    evt = verifyStripeWebhookEvent(raw, signature, secret, stripeKey())
  } catch {
    // Not from Stripe (or a different endpoint's secret).
    throw createError({ statusCode: 400, statusMessage: 'Bad signature' })
  }

  const billing = await dispatchCompanyBillingEvent(evt)
  if (billing) return billing

  if (evt.type !== 'checkout.session.completed') return { received: true, ignored: evt.type }

  const session = evt.data.object as Stripe.Checkout.Session
  const orgId = session.metadata?.orgId
  const invoiceId = session.metadata?.invoiceId
  if (!isUuid(orgId) || !invoiceId) {
    console.warn('[stripe] completed session without our metadata', session.id)
    return { received: true, ignored: 'not ours' }
  }
  // Cards are paid by now. A delayed method (bank debit) would be "unpaid"
  // here; v1 doesn't record those.
  if (session.payment_status !== 'paid') {
    console.warn('[stripe] session completed but not paid yet', session.id, session.payment_status)
    return { received: true, ignored: `payment_status ${session.payment_status}` }
  }

  const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null
  const { data: outcome, error } = await adminClient().rpc('record_stripe_payment', {
    p_event_id: evt.id,
    p_event_type: evt.type,
    p_org: orgId,
    p_invoice: invoiceId,
    p_amount: (session.amount_total ?? 0) / 100,
    p_paid_at: new Date(evt.created * 1000).toISOString(),
    p_session_id: session.id,
    p_payment_intent: pi,
  })
  // A database error must make Stripe retry, so it's a 500.
  if (error) {
    console.error('[stripe] could not record payment', session.id, error.message)
    throw createError({ statusCode: 500, statusMessage: 'Could not record payment' })
  }
  console.info('[stripe]', outcome, { invoiceId, session: session.id, event: evt.id })

  if (outcome === 'paid' || outcome === 'partial' || outcome === 'duplicate') {
    const { data: inv } = await adminClient().from('invoices').select('number, data').eq('org_id', orgId).eq('id', invoiceId).maybeSingle()
    if (inv) {
      const d = inv.data as { customer?: { name?: string }, total?: number }
      const who = d.customer?.name || 'A customer'
      const amount = usd((session.amount_total ?? 0) / 100)
      const left = Math.max(0, Math.round((Number((inv.data as { total?: number }).total ?? 0) - (amountNum((inv.data as { payments?: { amount?: number }[] }).payments))) * 100) / 100)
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
    }
  }
  return { received: true, outcome }
})
