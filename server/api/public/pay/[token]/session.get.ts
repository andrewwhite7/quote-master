// Back from Stripe checkout: has Stripe taken the payment for THIS invoice?
// Read-only. It never marks anything paid (the webhook does that); it only
// lets the pay page say "payment received, finishing up" instead of offering
// Pay again while the webhook is still on its way.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const token = getRouterParam(event, 'token') ?? ''
  const id = String(getQuery(event).id ?? '')
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(id)) return { stripePaid: false }
  const { link } = await invoiceForToken(token)
  if (!stripeEnabled()) return { stripePaid: false }
  try {
    const s = await stripe().checkout.sessions.retrieve(id)
    // Only a session made for this invoice counts.
    const ours = s.metadata?.invoiceId === link.invoice_id && s.metadata?.orgId === link.org_id
    return { stripePaid: ours && s.status === 'complete' && s.payment_status === 'paid' }
  } catch {
    return { stripePaid: false }
  }
})
