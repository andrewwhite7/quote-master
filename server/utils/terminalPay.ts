import type Stripe from 'stripe'
import { paymentsOf } from '../../app/utils/payments'
import type { StaffInvoiceRow } from './staffInvoice'

export const TERMINAL_ENTRY = 'terminal'

type Address = { line1: string, city: string, state: string, postal_code: string, country: string }

const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''

/** Charge amount from the invoice. Client amounts are ignored except as a custom request that is re-checked. */
export function terminalChargeAmount(inv: { balance: number, deposit: { due: number } | null }, kind: unknown, custom?: unknown) {
  if (kind === 'deposit') {
    const due = inv.deposit?.due ?? 0
    if (!(due > 0)) throw createError({ statusCode: 409, statusMessage: 'No deposit is due on this invoice.' })
    return { kind: 'deposit' as const, amount: due }
  }
  if (kind === 'custom') {
    const amount = Number(custom)
    if (!Number.isFinite(amount)) throw createError({ statusCode: 400, statusMessage: 'Enter the amount to charge.' })
    return { kind: 'custom' as const, amount }
  }
  return { kind: 'balance' as const, amount: inv.balance }
}

export function assertChargeable(inv: { status: string, balance: number }, amount: number) {
  if (inv.status === 'paid' || inv.balance <= 0) throw createError({ statusCode: 409, statusMessage: 'This invoice is already paid. Thank you!' })
  const cents = toCents(amount)
  if (!Number.isSafeInteger(cents) || cents < 50) throw createError({ statusCode: 400, statusMessage: 'Card payments start at $0.50.' })
  if (cents > toCents(inv.balance)) throw createError({ statusCode: 409, statusMessage: `Only ${inv.balance.toFixed(2)} is left to pay on this invoice.` })
  return cents
}

function fromStripeAddress(a: { line1?: string | null, city?: string | null, state?: string | null, postal_code?: string | null, country?: string | null } | null | undefined): Address | null {
  const line1 = text(a?.line1)
  const city = text(a?.city)
  const state = text(a?.state)
  const postal_code = text(a?.postal_code)
  const country = text(a?.country) || 'US'
  if (!line1 || !city || !state || !postal_code) return null
  return { line1, city, state, postal_code, country }
}

/** Business address Stripe already has for this connected (or platform) account. */
export async function terminalAddress(client: Stripe, stripeAccount: string | undefined): Promise<Address> {
  const account = stripeAccount
    ? await client.accounts.retrieve(stripeAccount)
    : await client.accounts.retrieveCurrent()
  const found = fromStripeAddress(account.company?.address)
    || fromStripeAddress(account.individual?.address)
    || fromStripeAddress(account.business_profile?.support_address)
  if (!found) throw createError({ statusCode: 409, statusMessage: 'Add a business address on the shop’s Stripe account before using Tap to Pay.' })
  return found
}

export async function ensureTerminalLocation(orgId: string) {
  const { client, stripeAccount } = await stripeForOrg(orgId)
  const db = adminClient()
  const orgRead = await db.from('organizations').select('stripe_terminal_location_id, name, settings').eq('id', orgId).maybeSingle()
  if (orgRead.error && missingDbColumn(orgRead.error, 'stripe_terminal_location_id')) {
    throw createError({ statusCode: 503, statusMessage: 'Tap to Pay needs the Terminal database update. Apply it on dev first.' })
  }
  const orgRow = orgRead.data
  const existing = typeof orgRow?.stripe_terminal_location_id === 'string' ? orgRow.stripe_terminal_location_id : ''
  const options = acct({ stripeAccount })
  if (existing) {
    try {
      const loc = await client.terminal.locations.retrieve(existing, undefined, options)
      if (!('deleted' in loc && loc.deleted)) return { locationId: loc.id, stripeAccount, displayName: loc.display_name }
    } catch (e) {
      if ((e as { code?: string }).code !== 'resource_missing') throw e
    }
  }
  const org = await getOrg(orgId)
  const address = await terminalAddress(client, stripeAccount)
  const created = await client.terminal.locations.create({
    display_name: org.business.slice(0, 100) || 'Shop',
    address,
    metadata: { orgId },
  }, acct({ stripeAccount }, { idempotencyKey: `terminal-location:${orgId}:${stripeAccount ?? 'platform'}:${existing || 'first'}` }))
  const update = db.from('organizations')
    .update({ stripe_terminal_location_id: created.id })
    .eq('id', orgId)
  const claim = existing ? update.eq('stripe_terminal_location_id', existing) : update.is('stripe_terminal_location_id', null)
  const { data: claimed } = await claim.select('stripe_terminal_location_id').maybeSingle()
  if (!claimed) {
    const { data: again } = await db.from('organizations').select('stripe_terminal_location_id').eq('id', orgId).maybeSingle()
    const saved = typeof again?.stripe_terminal_location_id === 'string' ? again.stripe_terminal_location_id : ''
    if (saved && saved !== existing) return { locationId: saved, stripeAccount, displayName: created.display_name }
  }
  return { locationId: created.id, stripeAccount, displayName: created.display_name }
}

async function cancelIntent(client: Stripe, stripeAccount: string | undefined, id: string) {
  try {
    const pi = await client.paymentIntents.retrieve(id, undefined, acct({ stripeAccount }))
    if (pi.status === 'succeeded' || pi.status === 'processing' || pi.status === 'requires_capture') return pi
    if (pi.status !== 'canceled') await client.paymentIntents.cancel(id, undefined, acct({ stripeAccount }))
    return pi
  } catch (e) {
    if ((e as { code?: string }).code === 'resource_missing') return null
    throw e
  }
}

/** Drop or block an open Terminal PaymentIntent before Checkout starts. */
export async function releaseTerminalIntent(orgId: string, invoiceId: string, row: { terminal_payment_intent_id?: string | null, data: StaffInvoiceRow['data'] }) {
  const id = row.terminal_payment_intent_id
  if (!id) return
  const recorded = paymentsOf(row.data as never).some(p => p.stripe?.sessionId === id || p.stripe?.paymentIntentId === id)
  if (recorded) {
    await adminClient().from('invoices').update({ terminal_payment_intent_id: null }).eq('org_id', orgId).eq('id', invoiceId).eq('terminal_payment_intent_id', id)
    return
  }
  const { client, stripeAccount } = await stripeForOrg(orgId)
  const pi = await cancelIntent(client, stripeAccount, id)
  if (pi && (pi.status === 'succeeded' || pi.status === 'processing' || pi.status === 'requires_capture')) {
    throw createError({ statusCode: 409, statusMessage: 'We’re confirming your last payment. Give it a minute, then reload.' })
  }
  await adminClient().from('invoices').update({ terminal_payment_intent_id: null }).eq('org_id', orgId).eq('id', invoiceId).eq('terminal_payment_intent_id', id)
}

export async function createTerminalIntent(opts: {
  orgId: string
  invoiceId: string
  row: StaffInvoiceRow
  kind: unknown
  customAmount?: unknown
  expectedBalance: unknown
}) {
  const inv = publicInvoice(opts.row.number, opts.row.data as never)
  if (opts.expectedBalance !== inv.balance) throw createError({ statusCode: 409, statusMessage: 'Invoice changed. Check the balance before charging.' })
  const picked = terminalChargeAmount(inv, opts.kind, opts.customAmount)
  const cents = assertChargeable(inv, picked.amount)
  const org = await getOrg(opts.orgId)
  const blocked = qaSandboxChargeRefusal(org.qaSandbox, stripeKey())
  if (blocked) throw createError({ statusCode: 403, statusMessage: blocked })
  const { client, stripeAccount } = await stripeForOrg(opts.orgId)
  const db = adminClient()

  if (opts.row.checkout_session_id) {
    const places = stripeAccount ? [{ stripeAccount }, {}] : [{ stripeAccount }]
    for (const where of places) {
      try {
        const prev = await client.checkout.sessions.retrieve(opts.row.checkout_session_id, undefined, acct(where))
        if (prev.status === 'complete') {
          const recorded = paymentsOf(opts.row.data as never).some(p => p.stripe?.sessionId === prev.id)
          if (!recorded) throw createError({ statusCode: 409, statusMessage: 'We’re confirming your last payment. Give it a minute, then reload.' })
        } else if (prev.status === 'open') {
          if (prev.metadata?.entry === 'staff') throw createError({ statusCode: 409, statusMessage: 'A card payment is open. Finish or cancel it on the invoice first.' })
          await client.checkout.sessions.expire(prev.id, undefined, acct(where))
        } else if (prev.status !== 'expired') {
          throw createError({ statusCode: 409, statusMessage: 'Still checking the last payment.' })
        }
        break
      } catch (e) {
        if (where === places[0] && stripeAccount && (e as { code?: string }).code === 'resource_missing') continue
        throw e
      }
    }
  }

  const previous = opts.row.terminal_payment_intent_id
  if (previous) {
    const existing = await client.paymentIntents.retrieve(previous, undefined, acct({ stripeAccount })).catch((e: { code?: string }) => {
      if (e.code === 'resource_missing') return null
      throw e
    })
    if (existing) {
      if (existing.metadata?.orgId !== opts.orgId || existing.metadata.invoiceId !== opts.invoiceId) {
        throw createError({ statusCode: 409, statusMessage: 'Cannot verify the open payment' })
      }
      if (existing.status === 'succeeded' || existing.status === 'processing' || existing.status === 'requires_capture') {
        return { intent: existing, reused: true }
      }
      if (existing.status !== 'canceled' && existing.amount === cents && existing.metadata.kind === picked.kind) {
        return { intent: existing, reused: true }
      }
      if (existing.status !== 'canceled') await client.paymentIntents.cancel(previous, undefined, acct({ stripeAccount }))
    }
  }

  const minute = Math.floor(Date.now() / 60000)
  const intent = await client.paymentIntents.create({
    amount: cents,
    currency: 'usd',
    allowed_payment_method_types: ['card_present'],
    capture_method: 'automatic',
    description: `INV-${opts.row.number}`,
    metadata: {
      orgId: opts.orgId,
      invoiceId: opts.invoiceId,
      invoiceNumber: String(opts.row.number),
      entry: TERMINAL_ENTRY,
      kind: picked.kind,
      amount: String(cents),
      balance: String(toCents(inv.balance)),
    },
  }, acct({ stripeAccount }, { idempotencyKey: `terminal:${opts.orgId}:${opts.invoiceId}:${previous ?? 'first'}:${cents}:${picked.kind}:${minute}` }))

  const update = db.from('invoices').update({ terminal_payment_intent_id: intent.id })
    .eq('org_id', opts.orgId).eq('id', opts.invoiceId).eq('deleted', false)
  const claim = previous ? update.eq('terminal_payment_intent_id', previous) : update.is('terminal_payment_intent_id', null)
  const { data, error } = await claim.select('id').maybeSingle()
  if (error || !data) {
    await client.paymentIntents.cancel(intent.id, undefined, acct({ stripeAccount })).catch(() => {})
    throw createError({ statusCode: 409, statusMessage: 'Checkout changed. Check the invoice before retrying.' })
  }
  return { intent, reused: false }
}

export function recordedTerminalPayment(row: StaffInvoiceRow, paymentIntentId: string) {
  return paymentsOf(row.data as never).find(p => p.by === 'stripe' && (p.stripe?.sessionId === paymentIntentId || p.stripe?.paymentIntentId === paymentIntentId))
}
