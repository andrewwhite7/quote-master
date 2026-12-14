/**
 * Native /billing status. Same access rule as company billing (comped,
 * active, trialing, or past_due inside a 3-day grace). No prices, no
 * checkout. A failed read is "unknown": it must not invent a lock on first
 * paint, and it must not clear a lock we already showed.
 */

/** Past-due access window. Keep in step with company billing's grace. */
export const NATIVE_PLAN_GRACE_MS = 3 * 24 * 60 * 60 * 1000

export interface CompanyPlanRow {
  comp_trial_end?: string | null
  comped: boolean | null
  status: string | null
  past_due_since: string | null
}

export type PlanCheck =
  | { state: 'active' }
  | { state: 'inactive' }
  | { state: 'unknown' }

export function planCheckFromRow(row: CompanyPlanRow | null, now = Date.now()): 'active' | 'inactive' {
  if (!row) return 'inactive'
  if (row.comp_trial_end && now < Date.parse(row.comp_trial_end)) return 'active'
  if (row.comped === true) return 'active'
  if (row.status === 'active' || row.status === 'trialing') return 'active'
  if (row.status === 'past_due' && row.past_due_since) {
    const since = Date.parse(row.past_due_since)
    if (!Number.isNaN(since) && now <= since + NATIVE_PLAN_GRACE_MS) return 'active'
  }
  return 'inactive'
}

export function planCheckFromQuery(
  data: CompanyPlanRow | null,
  error: { code?: string, message?: string } | null,
  now = Date.now(),
): PlanCheck {
  if (error) return { state: 'unknown' }
  return { state: planCheckFromRow(data, now) }
}

/**
 * Where the native screen goes after a read.
 * Active → home. Inactive → stay. Unknown on first paint → home (billing
 * may not be deployed, or the network failed before we knew). Unknown while
 * the inactive screen is already up → stay, so a blip does not open the app.
 */
export function planScreenAfterCheck(check: PlanCheck, showingInactive: boolean): 'home' | 'inactive' {
  if (check.state === 'active') return 'home'
  if (check.state === 'inactive') return 'inactive'
  return showingInactive ? 'inactive' : 'home'
}
