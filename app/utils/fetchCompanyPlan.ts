import type { SupabaseClient } from '@supabase/supabase-js'
import { planCheckFromQuery, type CompanyPlanRow, type PlanCheck } from '~/utils/nativePlanStatus'

/**
 * Re-read company billing status. A missing table or a network error is
 * `unknown` (not "inactive"), so this screen does not lock the app before
 * billing exists. No prices and no checkout URLs are read.
 */
export async function fetchCompanyPlan(supabase: SupabaseClient, orgId: string): Promise<PlanCheck> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { state: 'unknown' }
  try {
    const { data, error } = await supabase
      .from('company_billing')
      .select('comped, status, past_due_since')
      .eq('org_id', orgId)
      .abortSignal(AbortSignal.timeout(5000))
      .maybeSingle()
    return planCheckFromQuery((data ?? null) as CompanyPlanRow | null, error)
  } catch {
    return { state: 'unknown' }
  }
}
