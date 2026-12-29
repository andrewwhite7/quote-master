// Cancel an in-flight Tap to Pay PaymentIntent that has not succeeded.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const body = await readBody(event) ?? {}
  const { orgId, invoiceId, row } = await staffInvoice(event, body)
  const paymentIntentId = typeof body.paymentIntentId === 'string' ? body.paymentIntentId : row.terminal_payment_intent_id
  if (!paymentIntentId) return { state: 'ready' }
  if (recordedTerminalPayment(row, paymentIntentId)) return { state: 'paid' }
  if ((await orgPaymentRoute(orgId)).kind === 'none') return { state: 'stripe_not_connected' }
  const { client, stripeAccount } = await stripeForOrg(orgId)
  const pi = await client.paymentIntents.retrieve(paymentIntentId, undefined, acct({ stripeAccount })).catch((e: { code?: string }) => {
    if (e.code === 'resource_missing') return null
    throw e
  })
  if (pi && (pi.metadata?.orgId !== orgId || pi.metadata.invoiceId !== invoiceId)) {
    throw createError({ statusCode: 409, statusMessage: 'Cannot verify payment' })
  }
  if (pi && (pi.status === 'succeeded' || pi.status === 'processing' || pi.status === 'requires_capture')) {
    return { state: 'pending' }
  }
  if (pi && pi.status !== 'canceled') await client.paymentIntents.cancel(paymentIntentId, undefined, acct({ stripeAccount }))
  await adminClient().from('invoices').update({ terminal_payment_intent_id: null })
    .eq('org_id', orgId).eq('id', invoiceId).eq('terminal_payment_intent_id', paymentIntentId)
  return { state: 'ready' }
})
