import process from 'node:process'
import { paymentsOf } from '../../../app/utils/payments'
import { dataHasAssignee } from '../../../app/utils/jobAssignees'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const body = await readBody(event)
  const { orgId, jobId, action, attempt } = body ?? {}
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  const { role, user } = await caller(event, orgId)
  const db = adminClient()
  let invoiceId = body.invoiceId
  // Tech sync deliberately strips invoice IDs and prices. Resolve the link
  // on the server, returning only what is needed to collect this payment.
  if (role === 'tech') {
    if (typeof jobId !== 'string') throw createError({ statusCode: 403, statusMessage: 'Assigned job required' })
    const { data: job } = await db.from('jobs').select('data').eq('org_id', orgId).eq('id', jobId).eq('deleted', false).maybeSingle()
    if (!job || !dataHasAssignee(job.data, user.id)) throw createError({ statusCode: 403, statusMessage: 'Assigned job required' })
    invoiceId = job.data.invoiceId
  }
  if (typeof invoiceId !== 'string' || !invoiceId) throw createError({ statusCode: 400, statusMessage: 'Missing invoice' })
  const { data: row } = await selectInvoicePayRow(orgId, invoiceId, { deleted: false })
  if (!row || (role === 'tech' && row.data.jobId !== jobId)) throw createError({ statusCode: 404, statusMessage: 'Invoice unavailable' })
  const inv = publicInvoice(row.number, row.data as never)
  const previous = row.checkout_session_id ?? null
  if (action === 'start' && row.terminal_payment_intent_id) {
    const recorded = paymentsOf(row.data as never).some(p => p.stripe?.sessionId === row.terminal_payment_intent_id || p.stripe?.paymentIntentId === row.terminal_payment_intent_id)
    if (!recorded) throw createError({ statusCode: 409, statusMessage: 'A Tap to Pay payment is open. Finish or cancel it first.' })
  }
  const info = { number: row.number, balance: inv.balance, due: inv.deposit?.due ?? 0, status: inv.status, previous }
  if (attempt) {
    const paid = paymentsOf(row.data as never).find(p => p.by === 'stripe' && p.stripe?.sessionId === attempt)
    if (paid) return { ...info, state: 'paid', amount: paid.amount }
    if ((row.data.stripeDuplicates as Array<{ sessionId: string }> | undefined)?.some(p => p.sessionId === attempt)) return { ...info, state: 'duplicate' }
  }
  // A company that can't take cards through Stripe gets a distinct state on
  // load, so staff are never offered card entry that would only return a 409.
  if ((await orgPaymentRoute(orgId)).kind === 'none') return { ...info, state: 'stripe_not_connected' }
  const key = process.env.STRIPE_PUBLISHABLE_KEY?.trim()
  const configured = key?.startsWith(stripeTestMode() ? 'pk_test_' : 'pk_live_')
  if (action === 'start') {
    if (!configured) throw createError({ statusCode: 503, statusMessage: 'Card entry needs a matching Stripe publishable key. Use a pay link.' })
    if (previous !== body.previous || inv.balance !== body.balance || !['deposit', 'balance', 'custom'].includes(body.kind)) {
      throw createError({ statusCode: 409, statusMessage: 'Invoice changed. Check the balance before charging.' })
    }
    const session = await invoiceCheckout(event, { org_id: orgId, invoice_id: invoiceId }, row as never, { kind: body.kind, amount: body.amount })
    return { ...info, state: 'created', previous: session.id }
  }
  if (!previous || paymentsOf(row.data as never).some(p => p.stripe?.sessionId === previous)) return { ...info, state: 'ready' }
  const { client, stripeAccount } = await stripeForOrg(orgId)
  const options = acct({ stripeAccount })
  const session = await client.checkout.sessions.retrieve(previous, undefined, options)
  if (session.metadata?.orgId !== orgId || session.metadata.invoiceId !== invoiceId) throw createError({ statusCode: 409, statusMessage: 'Cannot verify checkout' })
  if (session.status === 'expired') return { ...info, state: 'ready' }
  if (session.status !== 'open') return { ...info, state: 'pending' }
  if (session.metadata.entry !== 'staff') return { ...info, state: 'ready' }
  if (action === 'cancel' && attempt === previous) {
    await client.checkout.sessions.expire(previous, undefined, options)
    return { ...info, state: 'ready' }
  }
  if (!configured || inv.status === 'paid' || Number(session.metadata.balance) !== toCents(inv.balance)
    || qaSandboxChargeRefusal((await getOrg(orgId)).qaSandbox, stripeKey())) return { ...info, state: 'changed' }
  return { ...info, state: 'open', key, stripeAccount, secret: session.client_secret, amount: Number(session.amount_total) / 100, needsEmail: !session.customer_email }
})
