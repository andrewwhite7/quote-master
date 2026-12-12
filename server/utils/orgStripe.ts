import { makeStripeForOrg, ORG_STRIPE_COLUMNS, type OrgStripeRow } from './stripeConnect'

// The real wiring for stripeForOrg / orgPaymentRoute: the organization row is
// read on the server (from the pay link's org_id), the platform client comes
// from stripe(). Card checkout, session status and expiring the previous
// session must get their client ONLY through stripeForOrg().
export async function loadOrgStripe(orgId: string) {
  const { data } = await adminClient().from('organizations').select(ORG_STRIPE_COLUMNS).eq('id', orgId).maybeSingle()
  return (data as OrgStripeRow | null) ?? null
}

const wired = makeStripeForOrg({ secretKey: stripeKey, loadOrg: loadOrgStripe, platformClient: stripe })
export const orgPaymentRoute = wired.orgPaymentRoute
export const stripeForOrg = wired.stripeForOrg
