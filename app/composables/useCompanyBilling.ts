import {
  billingCacheKey,
  billingFromCache,
  clearBillingCacheStorage,
  emptyBilling,
  serializeBilling,
  type CompanyBilling,
} from '~/utils/billingAccess'

// A successful read is reused for a few seconds so every tap doesn't refetch.
// A failed read is not cached: the next navigation tries again.
let memory: { orgId: string, at: number, row: CompanyBilling | null } | null = null

export function resetBillingMemory() {
  memory = null
}

export function clearBillingCache() {
  resetBillingMemory()
  if (typeof localStorage === 'undefined') return
  clearBillingCacheStorage(localStorage)
}
const FRESH_MS = 30_000

type BillingRead = { ok: true, row: CompanyBilling | null } | { ok: false }

function mapRow(data: {
  comped: boolean
  status: string | null
  current_period_end: string | null
  trial_end: string | null
  past_due_since: string | null
  had_subscription: boolean
  cancel_at_period_end: boolean
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
}): CompanyBilling {
  return {
    comped: data.comped === true,
    status: data.status ?? null,
    currentPeriodEnd: data.current_period_end ?? null,
    trialEnd: data.trial_end ?? null,
    pastDueSince: data.past_due_since ?? null,
    hadSubscription: data.had_subscription === true,
    cancelAtPeriodEnd: data.cancel_at_period_end === true,
    stripeCustomerId: data.stripe_customer_id ?? null,
    stripeSubscriptionId: data.stripe_subscription_id ?? null,
  }
}

export function useCompanyBilling() {
  const supabase = useSupabaseClient()

  function cached(orgId: string): CompanyBilling | null {
    try {
      return billingFromCache(localStorage.getItem(billingCacheKey(orgId)))
    } catch {
      return null
    }
  }

  function remember(orgId: string, row: CompanyBilling | null) {
    try {
      // A confirmed "no row" is stored as an empty record so a later failed
      // read does not open the app. The first read, with nothing saved, still
      // fails open (see billingAccessDecision).
      localStorage.setItem(billingCacheKey(orgId), serializeBilling(row ?? emptyBilling()))
    } catch {
      // Private mode, or storage full. The in-memory read still works.
    }
  }

  async function read(orgId: string, force = false): Promise<BillingRead> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const saved = cached(orgId)
      return saved ? { ok: true, row: saved } : { ok: false }
    }
    if (!force && memory?.orgId === orgId && Date.now() - memory.at < FRESH_MS) {
      return { ok: true, row: memory.row }
    }
    try {
      const { data, error } = await supabase
        .from('company_billing')
        .select('comped, status, current_period_end, trial_end, past_due_since, had_subscription, cancel_at_period_end, stripe_customer_id, stripe_subscription_id')
        .eq('org_id', orgId)
        .abortSignal(AbortSignal.timeout(5000))
        .maybeSingle()
      if (error) return { ok: false }
      const row = data ? mapRow(data as Parameters<typeof mapRow>[0]) : null
      remember(orgId, row)
      memory = { orgId, at: Date.now(), row }
      return { ok: true, row }
    } catch {
      return { ok: false }
    }
  }

  return { read, cached }
}
