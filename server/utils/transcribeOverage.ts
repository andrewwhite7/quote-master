import { adminClient } from './team'
import { qaSandboxChargeRefusal, stripe, stripeEnabled, stripeKey } from './stripe'
import { INCLUDED_USD, monthLabel, overageCents } from './transcribeCost'

const ACTIVE_STATUSES = new Set(['active', 'trialing', 'past_due'])

// Monthly pass-through of dictation cost beyond the included amount. Adds a
// pending invoice item to the company's Stripe customer; it lands on the next
// subscription invoice. The idempotency key makes a re-run safe.
export async function billTranscribeOverage(now = new Date()): Promise<{ billed: number, skipped: number, failed: number }> {
  const out = { billed: 0, skipped: 0, failed: 0 }
  if (!stripeEnabled()) return out
  const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10)
  const db = adminClient()
  const { data, error } = await db.from('transcribe_monthly').select('org_id, month, cost_usd')
    .is('overage_billed_at', null).lt('month', thisMonth).gt('cost_usd', INCLUDED_USD).limit(200)
  if (error) { console.error('[transcribe-overage] read failed', error.code); out.failed++; return out }
  for (const r of data ?? []) {
    const cents = overageCents(Number(r.cost_usd))
    try {
      const { data: bill, error: billErr } = await db.from('company_billing')
        .select('stripe_customer_id, stripe_subscription_id, status, comped').eq('org_id', r.org_id).maybeSingle()
      const { data: org, error: orgErr } = await db.from('organizations').select('qa_sandbox').eq('id', r.org_id).maybeSingle()
      // Fail closed: never decide on the QA-sandbox flag or billing state from a failed or empty read.
      if (billErr || orgErr || !org) { console.error('[transcribe-overage] lookup failed', billErr?.code ?? orgErr?.code ?? 'no-org'); out.failed++; continue }
      const b = bill as { stripe_customer_id?: string | null, stripe_subscription_id?: string | null, status?: string | null, comped?: boolean | null } | null
      const customer = b?.stripe_customer_id
      // No Stripe customer, comped, or not in an active billing state: leave it unbilled for review.
      if (cents < 1 || !customer || b?.comped || !ACTIVE_STATUSES.has(b?.status ?? '')) { out.skipped++; continue }
      // QA company on a live key: leave it unbilled.
      if (qaSandboxChargeRefusal((org as { qa_sandbox?: boolean }).qa_sandbox === true, stripeKey())) { out.skipped++; continue }
      await stripe().invoiceItems.create({
        customer,
        amount: cents,
        currency: 'usd',
        ...(b?.stripe_subscription_id ? { subscription: b.stripe_subscription_id } : {}),
        description: `Dictation usage over the included $${INCLUDED_USD} (${monthLabel(r.month)})`,
      }, { idempotencyKey: `transcribe-overage-${r.org_id}-${r.month}` })
      const { error: updErr } = await db.from('transcribe_monthly').update({ overage_billed_cents: cents, overage_billed_at: new Date().toISOString() })
        .eq('org_id', r.org_id).eq('month', r.month)
      if (updErr) { console.error('[transcribe-overage] mark-billed failed', updErr.code); out.failed++; continue }
      out.billed++
    } catch (e) {
      console.error('[transcribe-overage] failed', (e as { code?: string }).code ?? 'error')
      out.failed++
    }
  }
  return out
}
