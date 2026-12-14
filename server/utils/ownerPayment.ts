import type Stripe from 'stripe'
import { idOf, invoiceSubscriptionId } from './billingMap'
import { ownerAlertsEnabled, sendOwnerAlert } from './ownerAlerts'
import { stripe } from './stripe'
import { adminClient, isUuid } from './team'

function qualifies(invoice: Stripe.Invoice) {
  return invoice.status === 'paid' && Number.isSafeInteger(invoice.amount_paid)
    && invoice.amount_paid > 0 && !!invoiceSubscriptionId(invoice)
}

// A deployment can start receiving events after a company already paid.
// Compare actual payment times, since invoices can be paid out of order.
export async function firstPaidInvoice(invoice: Stripe.Invoice, history: AsyncIterable<Stripe.Invoice>) {
  const paidAt = invoice.status_transitions.paid_at
  if (!paidAt) return false
  let found = false
  for await (const other of history) {
    if (!qualifies(other)) continue
    if (other.id === invoice.id) {
      found = true
      continue
    }
    const time = other.status_transitions.paid_at
    if (!time || time < paidAt || (time === paidAt && other.id < invoice.id)) return false
  }
  if (!found) throw new Error('Paid invoice not visible yet')
  return true
}

export async function notifyOwnerPayment(evt: Stripe.Event) {
  if (evt.type !== 'invoice.paid' || evt.account || !evt.livemode || !ownerAlertsEnabled()) return 'ignored'
  const invoice = evt.data.object
  const customer = idOf(invoice.customer)
  const subscription = invoiceSubscriptionId(invoice)
  if (!invoice.livemode || !customer || !subscription || !qualifies(invoice)) return 'ignored'

  const { data, error } = await adminClient().from('company_billing').select('org_id')
    .eq('stripe_subscription_id', subscription).eq('stripe_customer_id', customer).maybeSingle()
  if (error) throw new Error('Owner billing lookup failed')
  let orgId = data?.org_id
  if (!orgId) {
    // invoice.paid can arrive before Checkout or subscription.created.
    const sub = await stripe().subscriptions.retrieve(subscription)
    if (idOf(sub.customer) !== customer || sub.metadata.kind !== 'company_subscription'
      || !isUuid(sub.metadata.orgId)) return 'ignored'
    orgId = sub.metadata.orgId
  }

  const history = stripe().invoices.list({ customer, status: 'paid', limit: 100 })
  if (!await firstPaidInvoice(invoice, history)) return 'renewal'
  const currency = invoice.currency.toUpperCase()
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code' })
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2
  const divisor = ['ISK', 'UGX'].includes(currency) ? 100 : 10 ** digits
  await sendOwnerAlert(orgId, { kind: 'payment', amount: format.format(invoice.amount_paid / divisor), invoiceId: invoice.id })
  return 'processed'
}
