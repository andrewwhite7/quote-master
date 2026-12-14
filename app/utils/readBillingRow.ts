import type { SupabaseClient } from '@supabase/supabase-js'

// During rollout a missing column must not turn a locked company into a
// failed (fail-open) read. Retry only the pre-migration projection.
export async function readBillingRow<T>(client: SupabaseClient, orgId: string, columns: string) {
  const read = (fields: string) => client.from('company_billing')
    .select(fields)
    .eq('org_id', orgId)
    .abortSignal(AbortSignal.timeout(5000))
    .maybeSingle<T>()
  const result = await read(`comp_trial_end, ${columns}`)
  return result.error?.code === '42703' ? read(columns) : result
}
