// What the customer's pay link shows. Public (no account): invoice number,
// line items, total, and whether it's paid. Never costs.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'X-Robots-Tag', 'noindex')
  const { link, row } = await invoiceForToken(getRouterParam(event, 'token') ?? '')
  const org = await getOrg(link.org_id)
  const route = await orgPaymentRoute(link.org_id)
  return {
    invoice: publicInvoice(row.number, row.data),
    business: { name: org.business, phone: org.settings.phone ?? '', email: org.settings.email ?? '', website: org.settings.website ?? '', ...orgLook(link.org_id, org.settings) },
    // Per company: only if it has its own ready Stripe account (or the legacy flag).
    canPayOnline: route.kind !== 'none',
    testMode: stripeTestMode(),
  }
})
