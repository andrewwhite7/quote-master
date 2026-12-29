import { paymentsOf } from '../../../app/utils/payments'

// After a tap: report whether this PaymentIntent is recorded on the invoice.
// If Stripe already succeeded and the webhook is late, record it here with the
// same idempotent function the webhook uses (session id = PaymentIntent id).
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const body = await readBody(event) ?? {}
  const { orgId, invoiceId, row } = await staffInvoice(event, body)
  const inv = publicInvoice(row.number, row.data as never)
  const info = { number: row.number, balance: inv.balance, due: inv.deposit?.due ?? 0, status: inv.status }
  const paymentIntentId = typeof body.paymentIntentId === 'string' ? body.paymentIntentId : row.terminal_payment_intent_id
  if (!paymentIntentId) return { ...info, state: inv.status === 'paid' ? 'paid' : 'ready' }

  const paid = recordedTerminalPayment(row, paymentIntentId)
  if (paid) return { ...info, state: 'paid', amount: paid.amount }
  if (row.data.stripeDuplicates?.some(p => p.sessionId === paymentIntentId)) return { ...info, state: 'duplicate' }

  if ((await orgPaymentRoute(orgId)).kind === 'none') return { ...info, state: 'stripe_not_connected' }
  const { client, stripeAccount } = await stripeForOrg(orgId)
  const pi = await client.paymentIntents.retrieve(paymentIntentId, undefined, acct({ stripeAccount }))
  if (pi.metadata?.orgId !== orgId || pi.metadata.invoiceId !== invoiceId || pi.metadata.entry !== TERMINAL_ENTRY) {
    throw createError({ statusCode: 409, statusMessage: 'Cannot verify payment' })
  }
  if (pi.status === 'canceled') return { ...info, state: 'ready' }
  if (pi.status !== 'succeeded') return { ...info, state: 'pending', amount: pi.amount / 100 }

  if (String(pi.currency).toLowerCase() !== 'usd' || String(pi.amount) !== String(pi.metadata.amount)) {
    throw createError({ statusCode: 409, statusMessage: 'Cannot verify payment' })
  }
  const { data: outcome, error } = await adminClient().rpc('record_stripe_payment', {
    p_event_id: `terminal:${pi.id}`,
    p_event_type: 'payment_intent.succeeded',
    p_org: orgId,
    p_invoice: invoiceId,
    p_amount: pi.amount / 100,
    p_paid_at: new Date().toISOString(),
    p_session_id: pi.id,
    p_payment_intent: pi.id,
  })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not record payment' })
  if (outcome === 'paid' || outcome === 'partial' || outcome === 'duplicate') {
    await notifyPayment(orgId, invoiceId, outcome, { id: pi.id, amount_total: pi.amount } as never, pi.id)
  }
  const { data: fresh } = await adminClient().from('invoices').select('number,data,deleted,checkout_session_id,terminal_payment_intent_id')
    .eq('org_id', orgId).eq('id', invoiceId).maybeSingle()
  const next = publicInvoice(fresh?.number ?? row.number, (fresh?.data ?? row.data) as never)
  const recorded = paymentsOf((fresh?.data ?? row.data) as never).find(p => p.stripe?.sessionId === pi.id || p.stripe?.paymentIntentId === pi.id)
  if (outcome === 'duplicate') return { number: next.number, balance: next.balance, due: next.deposit?.due ?? 0, status: next.status, state: 'duplicate' }
  if (recorded) return { number: next.number, balance: next.balance, due: next.deposit?.due ?? 0, status: next.status, state: 'paid', amount: recorded.amount }
  return { number: next.number, balance: next.balance, due: next.deposit?.due ?? 0, status: next.status, state: 'pending', amount: pi.amount / 100 }
})
