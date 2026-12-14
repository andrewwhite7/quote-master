import { readBillingRow } from '~/utils/readBillingRow'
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
    const { data, error } = await readBillingRow<CompanyPlanRow>(supabase, orgId, 'comped, status, past_due_since')
    return planCheckFromQuery(data, error)
  } catch {
    return { state: 'unknown' }
  }
}
