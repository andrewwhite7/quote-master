// Customer tapped Pay: start a Stripe Checkout Session for the exact invoice
// total and send them to Stripe's page. Nothing is marked paid here; only the
// webhook does that.
import { paymentsOf } from '../../../../../app/utils/payments'

export default defineEventHandler(async (event) => {
  const token = getRouterParam(event, 'token') ?? ''
  const { link, row } = await invoiceForToken(token)
  const inv = publicInvoice(row.number, row.data)
  if (inv.status === 'paid' || inv.balance <= 0) throw createError({ statusCode: 409, statusMessage: 'This invoice is already paid. Thank you!' })
  // The customer picked what to pay: the deposit, the balance, or another
  // amount. Never more than what's due, and never below Stripe's minimum.
  const body = await readBody<{ amount?: number, kind?: string }>(event).catch(() => null)
  const wanted = body && Number.isFinite(Number(body.amount)) ? Number(body.amount) : (inv.deposit && inv.deposit.due > 0 ? inv.deposit.due : inv.balance)
  const cents = toCents(wanted)
  if (cents < 50) throw createError({ statusCode: 400, statusMessage: 'Card payments start at $0.50. Please call us.' })
  if (cents > toCents(inv.balance)) throw createError({ statusCode: 409, statusMessage: `Only ${inv.balance.toFixed(2)} is left to pay on this invoice.` })
  const kind = body?.kind === 'deposit' || body?.kind === 'balance' || body?.kind === 'custom' ? body.kind : (cents === toCents(inv.balance) ? 'balance' : 'partial')
  // Company comes from the pay link row on the server, never from the request body.
  // Resolve the payment route BEFORE any Stripe call: a company that hasn't
  // connected Stripe is refused here (409) and Stripe is never contacted.
  // stripeForOrg is the only way this path gets a Stripe client.
  const { client: s, stripeAccount } = await stripeForOrg(link.org_id)
  const org = await getOrg(link.org_id)
  const blocked = qaSandboxChargeRefusal(org.qaSandbox, stripeKey())
  if (blocked) throw createError({ statusCode: 403, statusMessage: blocked })
  const onAccount = { stripeAccount }
  const db = adminClient()

  // One open checkout per invoice: expire the previous one so it can't be paid
  // later on top of this one (e.g. a second tab).
  if (row.checkout_session_id) {
    // The previous session lives on the connected account, or, for a legacy
    // company that has since connected its own account, on the platform account.
    // Check the connected account first, then the platform (same client, no
    // stripeAccount), so an old platform session can't be paid on top of this one.
    const places = stripeAccount ? [onAccount, {}] : [onAccount]
    for (const where of places) {
      try {
        const prev = await s.checkout.sessions.retrieve(row.checkout_session_id, undefined, acct(where))
        if (prev.status === 'complete') {
          // A completed session is fine if it was a deposit/part payment that
          // our webhook already recorded: the balance above is what's left.
          // If it isn't recorded yet, don't start another checkout on top of a
          // payment that's still on its way in.
          const recorded = paymentsOf(row.data as never).some((p) => p.stripe?.sessionId === prev.id)
          if (!recorded) throw createError({ statusCode: 409, statusMessage: 'We’re confirming your last payment. Give it a minute, then reload.' })
        }
        if (prev.status === 'open') await s.checkout.sessions.expire(prev.id, undefined, acct(where))
        break
      } catch (e) {
        if ((e as { statusCode?: number }).statusCode === 409) throw e
        // Not on this account, or a session Stripe no longer knows about: try the next place.
      }
    }
  }

  const back = `${appOrigin(event)}/pay/${token}`
  const description = [inv.description, inv.customer.address].filter(Boolean).join(' · ').slice(0, 500)
  const session = await s.checkout.sessions.create({
    mode: 'payment',
    line_items: [{
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: cents,
        product_data: { name: `${org.business} - Invoice INV-${row.number}${cents < toCents(inv.balance) ? ' (partial payment)' : ''}`.slice(0, 250), ...(description ? { description } : {}) },
      },
    }],
    ...(row.data.customer?.email && isEmail(row.data.customer.email) ? { customer_email: row.data.customer.email } : {}),
    client_reference_id: `${link.org_id}:${link.invoice_id}`,
    metadata: { orgId: link.org_id, invoiceId: link.invoice_id, invoiceNumber: String(row.number), token, kind, amount: String(cents) },
    payment_intent_data: { metadata: { orgId: link.org_id, invoiceId: link.invoice_id, invoiceNumber: String(row.number) }, description: `INV-${row.number}` },
    success_url: `${back}?paid=1&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?canceled=1`,
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60, // 1 hour
  // Keyed on the session it replaces: tapping Pay twice in a row makes one
  // session, but after that one is expired (or another tab opens a new amount)
  // the next tap makes a fresh session instead of replaying the old one.
  }, acct(onAccount, { idempotencyKey: `checkout:${link.invoice_id}:${row.checkout_session_id ?? 'first'}:${cents}` }))

  await db.from('invoices').update({ checkout_session_id: session.id }).eq('org_id', link.org_id).eq('id', link.invoice_id)
  if (!session.url) throw createError({ statusCode: 502, statusMessage: 'Card payment didn’t start. Please try again.' })
  return { url: session.url }
})
