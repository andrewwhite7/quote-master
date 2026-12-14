import { createError } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type Stripe from 'stripe'
import { stripe } from './stripe'

type Organization = {
  name: string
  created_at: string
  members: { email: string }[]
  company_billing: {
    status: string | null
    trial_end: string | null
    comp_trial_end: string | null
    comped: boolean
  } | null
}

export function companySummary(rows: Organization[], now: number) {
  const companies = rows.map(row => {
    const billing = row.company_billing
    const status = billing?.status
    const free = !billing?.comped && Date.parse(billing?.comp_trial_end ?? '') > now
    const subscribed = status === 'active'
    const trialEnd = status === 'trialing' || subscribed
      ? billing?.trial_end ?? billing?.comp_trial_end
      : free ? billing?.comp_trial_end : billing?.trial_end ?? billing?.comp_trial_end
    const active = !subscribed && (free || (status === 'trialing' && (!trialEnd || Date.parse(trialEnd) > now)))
    return {
      name: row.name,
      owners: row.members.map(m => m.email),
      joined: row.created_at,
      trial: active ? 'Active' : trialEnd ? 'Ended' : 'None',
      trialEnd: trialEnd ?? null,
      subscription: status ?? 'None',
      comped: billing?.comped ?? false,
    }
  })
  function signups(days: number) {
    return companies.filter(c => Date.parse(c.joined) >= now - days * 86400000).length
  }
  return {
    companies,
    total: companies.length,
    new7: signups(7),
    new30: signups(30),
    trials: companies.filter(c => c.trial === 'Active').length,
    paying: companies.filter(c => c.subscription === 'active').length,
  }
}

// Only SquatchFlow subscriptions. Contractor invoice payments also use Stripe.
export async function stripeSummary(client: Stripe, date: Date) {
  const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000
  const currencies = new Map<string, { currency: string, mrr: number, month: number, all: number }>()
  function totals(currency: string) {
    const row = currencies.get(currency) ?? { currency, mrr: 0, month: 0, all: 0 }
    currencies.set(currency, row)
    return row
  }
  const subscriptions = new Set<string>()
  for await (const sub of client.subscriptions.list({ status: 'all', limit: 100 })) {
    if (sub.metadata.kind !== 'company_subscription') continue
    subscriptions.add(sub.id)
    if (sub.status !== 'active') continue
    const items = sub.items.has_more
      ? client.subscriptionItems.list({ subscription: sub.id, limit: 100 })
      : sub.items.data
    for await (const { price, quantity } of items) {
      const recurring = price.recurring
      if (!recurring || recurring.usage_type === 'metered') continue
      if (price.unit_amount === null) throw Error('Unsupported subscription price')
      const factors: Record<string, number> = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 }
      const factor = factors[recurring.interval]
      if (!factor) throw Error('Unsupported subscription interval')
      totals(price.currency).mrr += price.unit_amount * (quantity ?? 1) * factor / recurring.interval_count
    }
  }
  let failed = 0
  for await (const invoice of client.invoices.list({ limit: 100 })) {
    const sub = invoice.parent?.subscription_details?.subscription
    if (!sub || !subscriptions.has(typeof sub === 'string' ? sub : sub.id)) continue
    if (invoice.status === 'open' && invoice.attempt_count > 0 && invoice.amount_remaining > 0) failed++
    if (invoice.status !== 'paid') continue
    const row = totals(invoice.currency)
    row.all += invoice.amount_paid
    if ((invoice.status_transitions.paid_at ?? 0) >= month) row.month += invoice.amount_paid
  }
  return { failed, amounts: Array.from(currencies.values(), row => ({ ...row, mrr: Math.round(row.mrr) })) }
}

export async function platformOverview(db: SupabaseClient) {
  const rows: Organization[] = []
  const now = new Date()
  for (;;) {
    const { data, error } = await db.from('organizations')
      .select('name,created_at,members(email),company_billing(status,trial_end,comp_trial_end,comped)')
      .eq('members.role', 'owner').eq('members.active', true)
      .order('created_at', { ascending: false }).order('id')
      .range(rows.length, rows.length + 499)
      .returns<Organization[]>()
    if (error) throw createError({ statusCode: 502, statusMessage: 'Company data unavailable' })
    rows.push(...data)
    if (data.length < 500) break
  }
  let money = null
  try {
    money = await stripeSummary(stripe(), now)
  } catch {
    // Never report an unavailable or partially paginated Stripe result as zero.
  }
  return { ...companySummary(rows, now.getTime()), money }
}
