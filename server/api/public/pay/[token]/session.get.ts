// Back from Stripe checkout: has Stripe taken the payment for THIS invoice?
// Read-only. It never marks anything paid (the webhook does that); it only
// lets the pay page say "payment received, finishing up" instead of offering
// Pay again while the webhook is still on its way.
import { paymentsOf } from '../../../../../app/utils/payments'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const token = getRouterParam(event, 'token') ?? ''
  const id = String(getQuery(event).id ?? '')
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(id)) return { stripePaid: false }
  const { link, row } = await invoiceForToken(token)
  // Has our webhook applied this exact Checkout Session to the invoice?
  const recorded = paymentsOf(row.data as never).some((p) => p.stripe?.sessionId === id)
  if (!stripeEnabled()) return { stripePaid: false, recorded }
  try {
    // The session lives on the company's own account (or the platform account
    // for the legacy company); never look it up with the wrong one.
    const { client, stripeAccount } = await stripeForOrg(link.org_id)
    const s = await client.checkout.sessions.retrieve(id, undefined, acct({ stripeAccount }))
    // Only a session made for this invoice counts.
    const ours = s.metadata?.invoiceId === link.invoice_id && s.metadata?.orgId === link.org_id
    return { stripePaid: ours && s.status === 'complete' && s.payment_status === 'paid', recorded }
  } catch {
    return { stripePaid: false, recorded }
  }
})
