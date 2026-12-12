import { createError } from 'h3'
import { CLEARED_FLAGS, flagsFromAccount, type AccountLike, type ConnectFlags } from './stripeConnect'

// Shared processing for the two Stripe webhook endpoints:
//   /api/stripe/webhook          platform account events (legacy True Safe, later subscriptions)
//   /api/stripe/connect/webhook  events on connected accounts (carry evt.account)
// Pure (database and notifications are passed in), so the attribution rules are unit tested.

export interface EventLike {
  id: string
  type: string
  created: number
  livemode?: boolean
  account?: string | null
  data: { object: unknown }
}
interface SessionLike {
  id: string
  payment_status?: string | null
  amount_total?: number | null
  currency?: string | null
  metadata?: Record<string, string> | null
  payment_intent?: string | { id: string } | null
}
export interface OrgForWebhook { id: string, stripe_account_id: string | null, stripe_use_platform_account: boolean | null }
export interface RecordArgs {
  p_event_id: string, p_event_type: string, p_org: string, p_invoice: string,
  p_amount: number, p_paid_at: string, p_session_id: string, p_payment_intent: string | null,
}
export interface WebhookDeps {
  loadOrg: (orgId: string) => Promise<OrgForWebhook | null>
  orgIdForAccount: (account: string) => Promise<string | null>
  updateOrg: (orgId: string, patch: Partial<ConnectFlags>) => Promise<{ error: string | null }>
  record: (args: RecordArgs) => Promise<{ outcome: string | null, error: string | null }>
  /** Email/notify the team after a recorded payment. Never blocks recording. */
  afterRecorded: (outcome: string, info: { orgId: string, invoiceId: string, session: SessionLike, paymentIntent: string | null }) => Promise<void>
  log: { info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, error: (...a: unknown[]) => void }
}
export interface WebhookResult { received: true, ignored?: string, outcome?: string }

const ignore = (deps: WebhookDeps, why: string, ...detail: unknown[]): WebhookResult => {
  deps.log.warn('[stripe]', why, ...detail)
  return { received: true, ignored: why }
}
const isUuidLike = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)

/**
 * checkout.session.completed → record the payment, after proving the money
 * went where we expect.
 *  platform: the org must carry the explicit legacy flag, and the event must
 *            NOT come from a connected account.
 *  connect:  evt.account must equal the org's own account, the currency is
 *            usd and the amount is the one we put in the session metadata.
 * Rejections answer 200 (Stripe must not retry forever) and record nothing.
 * A database error throws 500 so Stripe retries.
 */
export async function handleCheckoutCompleted(evt: EventLike, mode: 'platform' | 'connect', deps: WebhookDeps): Promise<WebhookResult> {
  const session = evt.data.object as SessionLike
  const orgId = session.metadata?.orgId
  const invoiceId = session.metadata?.invoiceId
  if (!isUuidLike(orgId) || !invoiceId) return ignore(deps, 'not ours', session.id)
  if (session.payment_status !== 'paid') return ignore(deps, `payment_status ${session.payment_status}`, session.id)

  const org = await deps.loadOrg(orgId)
  if (!org) return ignore(deps, 'unknown org', session.id)
  if (mode === 'platform') {
    if (evt.account) return ignore(deps, 'connected-account event on the platform endpoint', session.id)
    if (org.stripe_use_platform_account !== true) return ignore(deps, 'org is not on the platform account', session.id, orgId)
  } else {
    if (!evt.account) return ignore(deps, 'missing evt.account', session.id)
    if (!org.stripe_account_id) return ignore(deps, 'org has no connected account', session.id, orgId)
    if (evt.account !== org.stripe_account_id) return ignore(deps, 'account mismatch', session.id, orgId)
    if (session.currency !== 'usd') return ignore(deps, 'currency is not usd', session.id)
    if (!Number.isInteger(session.amount_total) || String(session.amount_total) !== session.metadata?.amount) return ignore(deps, 'amount does not match what we asked for', session.id)
  }

  const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null
  const { outcome, error } = await deps.record({
    p_event_id: evt.id,
    p_event_type: evt.type,
    p_org: orgId,
    p_invoice: invoiceId,
    p_amount: (session.amount_total ?? 0) / 100,
    p_paid_at: new Date(evt.created * 1000).toISOString(),
    p_session_id: session.id,
    p_payment_intent: pi,
  })
  if (error) {
    deps.log.error('[stripe] could not record payment', session.id, error)
    throw createError({ statusCode: 500, statusMessage: 'Could not record payment' })
  }
  deps.log.info('[stripe]', outcome, { invoiceId, session: session.id, event: evt.id })
  if (outcome === 'paid' || outcome === 'partial' || outcome === 'duplicate') {
    await deps.afterRecorded(outcome, { orgId, invoiceId, session, paymentIntent: pi })
  }
  return { received: true, outcome: outcome ?? undefined }
}

/** Events on connected accounts. The org is found by evt.account, never by metadata. */
export async function handleConnectEvent(evt: EventLike, deps: WebhookDeps): Promise<WebhookResult> {
  if (evt.type === 'checkout.session.completed') return handleCheckoutCompleted(evt, 'connect', deps)
  if (evt.type !== 'account.updated' && evt.type !== 'account.application.deauthorized') return { received: true, ignored: evt.type }
  if (!evt.account) return ignore(deps, 'missing evt.account', evt.type)
  const orgId = await deps.orgIdForAccount(evt.account)
  if (!orgId) return ignore(deps, 'unknown account', evt.type)
  const patch = evt.type === 'account.updated'
    ? flagsFromAccount(evt.data.object as AccountLike, evt.livemode ?? null)
    : { ...CLEARED_FLAGS }
  const { error } = await deps.updateOrg(orgId, patch)
  if (error) {
    deps.log.error('[stripe] could not sync account', evt.type, error)
    throw createError({ statusCode: 500, statusMessage: 'Could not sync account' })
  }
  return { received: true, outcome: evt.type === 'account.updated' ? 'synced' : 'deauthorized' }
}
