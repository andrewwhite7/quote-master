// card_present PaymentIntent for Tap to Pay. Amount comes from the invoice.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const body = await readBody(event) ?? {}
  const { orgId, invoiceId, row } = await staffInvoice(event, body)
  if ((await orgPaymentRoute(orgId)).kind === 'none') throw createError({ statusCode: 409, statusMessage: 'Connect Stripe in Settings to take cards here.' })
  const { intent } = await createTerminalIntent({
    orgId, invoiceId, row, kind: body.kind, customAmount: body.amount, expectedBalance: body.balance,
  })
  if (!intent.client_secret) throw createError({ statusCode: 502, statusMessage: 'Could not start Tap to Pay. Try again.' })
  const inv = publicInvoice(row.number, row.data as never)
  return {
    paymentIntentId: intent.id,
    clientSecret: intent.client_secret,
    amount: intent.amount / 100,
    status: intent.status,
    balance: inv.balance,
    number: row.number,
  }
})
