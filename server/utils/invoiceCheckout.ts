import type { H3Event } from 'h3'
import { paymentsOf } from '../../app/utils/payments'

type Row = Awaited<ReturnType<typeof invoiceForToken>>['row']

// Only the authenticated staff route can omit the pay-link token.
export async function invoiceCheckout(event: H3Event, link: { org_id: string, invoice_id: string }, row: Row,
  body: { amount?: number, kind?: string } | null, token?: string) {
  const staff = token === undefined
  const inv = publicInvoice(row.number, row.data)
  if (inv.status === 'paid' || inv.balance <= 0) throw createError({ statusCode: 409, statusMessage: 'This invoice is already paid. Thank you!' })
  // The customer picked what to pay: the deposit, the balance, or another
  // amount. Never more than what's due, and never below Stripe's minimum.
  if (staff && (!Number.isFinite(body?.amount) || (body?.kind === 'balance' && body.amount !== inv.balance)
    || (body?.kind === 'deposit' && body.amount !== inv.deposit?.due))) {
    throw createError({ statusCode: 409, statusMessage: 'The amount changed. Refresh the invoice.' })
  }
  const wanted = body && Number.isFinite(Number(body.amount)) ? Number(body.amount) : (inv.deposit && inv.deposit.due > 0 ? inv.deposit.due : inv.balance)
  const cents = toCents(wanted)
  if (!Number.isSafeInteger(cents) || cents < 50) throw createError({ statusCode: 400, statusMessage: 'Card payments start at $0.50. Please call us.' })
  if (cents > toCents(inv.balance)) throw createError({ statusCode: 409, statusMessage: `Only ${inv.balance.toFixed(2)} is left to pay on this invoice.` })
  const kind = body?.kind === 'deposit' || body?.kind === 'balance' || body?.kind === 'custom' ? body.kind : (cents === toCents(inv.balance) ? 'balance' : 'partial')
  // Both routes resolve company membership or link ownership before this call.
  // Resolve the payment route BEFORE any Stripe call: a company that hasn't
  // connected Stripe is refused here (409) and Stripe is never contacted.
  // stripeForOrg is the only way this path gets a Stripe client.
  const { client: s, stripeAccount } = await stripeForOrg(link.org_id)
  const org = await getOrg(link.org_id)
  const blocked = qaSandboxChargeRefusal(org.qaSandbox, stripeKey())
  if (blocked) throw createError({ statusCode: 403, statusMessage: blocked })
  const onAccount = { stripeAccount }
  const db = adminClient()
  await releaseTerminalIntent(link.org_id, link.invoice_id, row)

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
        if (prev.status === 'open') {
          if (prev.metadata?.entry === 'staff') throw createError({ statusCode: 409, statusMessage: 'A card payment is open. Finish or cancel it on the invoice first.' })
          await s.checkout.sessions.expire(prev.id, undefined, acct(where))
        } else if (prev.status !== 'complete' && prev.status !== 'expired') {
          throw createError({ statusCode: 409, statusMessage: 'Still checking the last payment.' })
        }
        break
      } catch (e) {
        // Only try the legacy account on an actual lookup miss. A timeout
        // or a race with completion during expiry must block a second charge.
        if (where === onAccount && stripeAccount && (e as { code?: string }).code === 'resource_missing') continue
        throw e
      }
    }
  }

  const back = staff ? '' : `${appOrigin(event)}/pay/${token}`
  const description = [inv.description, inv.customer.address].filter(Boolean).join(' · ').slice(0, 500)
  const minute = Math.floor(Date.now() / 60000)
  const session = await s.checkout.sessions.create({
    mode: 'payment',
    // Keep retries in the same minute identical for Stripe idempotency.
    expires_at: minute * 60 + 3600,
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
    metadata: { orgId: link.org_id, invoiceId: link.invoice_id, invoiceNumber: String(row.number), ...(staff ? { entry: 'staff', balance: String(toCents(inv.balance)) } : { token }), kind, amount: String(cents) },
    payment_intent_data: { metadata: { orgId: link.org_id, invoiceId: link.invoice_id, invoiceNumber: String(row.number) }, description: `INV-${row.number}` },
    ...(staff ? {
      ui_mode: 'elements' as const,
      allowed_payment_method_types: ['card' as const],
    } : {
      success_url: `${back}?paid=1&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${back}?canceled=1`,
    }),
  }, acct(onAccount, { idempotencyKey: `checkout:${staff ? 'staff' : 'link'}:${link.org_id}:${link.invoice_id}:${row.checkout_session_id ?? 'first'}:${cents}:${kind}:${minute}` }))

  // Concurrent requests (including a pay link and a technician) may create
  // different sessions. Only release the winning URL or client secret.
  const update = db.from('invoices').update({ checkout_session_id: session.id })
    .eq('org_id', link.org_id).eq('id', link.invoice_id).eq('deleted', false)
  const claim = row.checkout_session_id ? update.eq('checkout_session_id', row.checkout_session_id) : update.is('checkout_session_id', null)
  const { data, error } = await claim.select('id').maybeSingle()
  if (error || !data) throw createError({ statusCode: 409, statusMessage: 'Checkout changed. Check the invoice before retrying.' })
  return session
}
