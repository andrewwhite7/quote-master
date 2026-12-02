// Customer tapped Pay: start a Stripe Checkout Session for the exact invoice
// total and send them to Stripe's page. Nothing is marked paid here; only the
// webhook does that.
export default defineEventHandler(async (event) => {
  const token = getRouterParam(event, 'token') ?? ''
  const { link, row } = await invoiceForToken(token)
  const inv = publicInvoice(row.number, row.data)
  if (inv.status === 'paid') throw createError({ statusCode: 409, statusMessage: 'This invoice is already paid. Thank you!' })
  const cents = toCents(inv.total)
  if (cents < 50) throw createError({ statusCode: 400, statusMessage: 'This invoice can’t be paid online. Please call us.' })
  const org = await getOrg(link.org_id)
  const s = stripe()
  const db = adminClient()

  // One open checkout per invoice: expire the previous one so it can't be paid
  // later on top of this one (e.g. a second tab).
  if (row.checkout_session_id) {
    try {
      const prev = await s.checkout.sessions.retrieve(row.checkout_session_id)
      if (prev.status === 'complete') throw createError({ statusCode: 409, statusMessage: 'This invoice was just paid. Thank you!' })
      if (prev.status === 'open') await s.checkout.sessions.expire(prev.id)
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 409) throw e
      // Older session Stripe no longer knows about: ignore.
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
        product_data: { name: `${org.business} - Invoice INV-${row.number}`.slice(0, 250), ...(description ? { description } : {}) },
      },
    }],
    ...(row.data.customer?.email && isEmail(row.data.customer.email) ? { customer_email: row.data.customer.email } : {}),
    client_reference_id: `${link.org_id}:${link.invoice_id}`,
    metadata: { orgId: link.org_id, invoiceId: link.invoice_id, invoiceNumber: String(row.number), token },
    payment_intent_data: { metadata: { orgId: link.org_id, invoiceId: link.invoice_id, invoiceNumber: String(row.number) }, description: `INV-${row.number}` },
    success_url: `${back}?paid=1&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?canceled=1`,
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60, // 1 hour
  }, { idempotencyKey: `checkout:${link.invoice_id}:${cents}:${Math.floor(Date.now() / 10_000)}` })

  await db.from('invoices').update({ checkout_session_id: session.id }).eq('org_id', link.org_id).eq('id', link.invoice_id)
  if (!session.url) throw createError({ statusCode: 502, statusMessage: 'Card payment didn’t start. Please try again.' })
  return { url: session.url }
})
