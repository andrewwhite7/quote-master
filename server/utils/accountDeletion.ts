// Who may delete their own account, and what that deletion is allowed to remove.
// Pure: no database, no Supabase client. The route enforces the result.

export type AccountRole = 'owner' | 'admin' | 'tech'

/** Real companies that must never be deleted, and whose memberships must never be removed, by this flow. */
export const PROTECTED_COMPANY_IDS = [
  '71ff3f4e-dd7f-4902-bcfa-72bc55c94b97',
  'bd742408-f594-4772-a090-299e4db4885e',
] as const

export const PROTECTED_ACCOUNT_MESSAGE = "This account can't be deleted in the app. Ask the person who invited you for help."

const PROTECTED = new Set<string>(PROTECTED_COMPANY_IDS.map((id) => id.toLowerCase()))

export interface AccountCompany {
  orgId: string
  name: string
  role: AccountRole
  /** Every other member row on this company, active or not. */
  others: { role: AccountRole }[]
}

export interface CompanyRef {
  orgId: string
  name: string
}

export type AccountPlan =
  | { ok: false, status: 403 | 409, message: string }
  | { ok: true, deleteCompanies: CompanyRef[], leaveCompanies: CompanyRef[] }

export function isProtectedCompany(orgId: string): boolean {
  return PROTECTED.has(orgId.trim().toLowerCase())
}

/** Hard guard. Call this before deleting a company or a membership row. */
export function deletionGuard(orgId: string): { allowed: true } | { allowed: false, status: 403, message: string } {
  if (isProtectedCompany(orgId)) return { allowed: false, status: 403, message: PROTECTED_ACCOUNT_MESSAGE }
  return { allowed: true }
}

function isManager(role: AccountRole): boolean {
  return role === 'owner' || role === 'admin'
}

function soleManagerMessage(names: string[]): string {
  const list = names.length === 1
    ? names[0]!
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  // Team roles are Admin and Tech. An Admin counts as an owner/admin here, and
  // the Team page can make a teammate an Admin. It cannot create another Owner.
  const tail = names.length === 1
    ? 'Make a teammate an Admin on the Team page first, then you can delete your account.'
    : 'Make a teammate an Admin on the Team page for each company first, then you can delete your account.'
  const lead = `You're the only owner of ${list}`
  return `${/[.!?]$/.test(lead.trim()) ? lead.trim() : `${lead}.`} ${tail}`
}

/**
 * Decide what deleting this user is allowed to do.
 * A protected company refuses the whole account (no partial leave).
 * The only owner/admin of a company that still has other people must hand
 * ownership off first. The last member takes the company with them.
 */
export function planAccountDeletion(companies: readonly AccountCompany[]): AccountPlan {
  for (const company of companies) {
    const guard = deletionGuard(company.orgId)
    if (!guard.allowed) return { ok: false, status: 403, message: guard.message }
  }

  const blocked: string[] = []
  const deleteCompanies: CompanyRef[] = []
  const leaveCompanies: CompanyRef[] = []

  for (const company of companies) {
    if (company.others.length === 0) {
      deleteCompanies.push({ orgId: company.orgId, name: company.name })
      continue
    }
    if (isManager(company.role) && !company.others.some((other) => isManager(other.role))) {
      blocked.push(company.name || 'your company')
      continue
    }
    leaveCompanies.push({ orgId: company.orgId, name: company.name })
  }

  if (blocked.length) return { ok: false, status: 409, message: soleManagerMessage(blocked) }
  return { ok: true, deleteCompanies, leaveCompanies }
}

export function sameCompanyName(typed: string, actual: string): boolean {
  return typed.trim().toLocaleLowerCase('en-US') === actual.trim().toLocaleLowerCase('en-US')
}

export function confirmDeletion(
  plan: Extract<AccountPlan, { ok: true }>,
  input: { confirm?: unknown, companyNames?: unknown },
): { ok: true } | { ok: false, message: string } {
  const confirm = typeof input.confirm === 'string' ? input.confirm.trim().toLocaleLowerCase('en-US') : ''
  if (confirm !== 'delete') return { ok: false, message: 'Type DELETE to confirm.' }
  const typed = Array.isArray(input.companyNames)
    ? input.companyNames.filter((name): name is string => typeof name === 'string')
    : []
  for (const company of plan.deleteCompanies) {
    if (!typed.some((name) => sameCompanyName(name, company.name))) {
      return { ok: false, message: `Type ${company.name} to confirm that company will be deleted.` }
    }
  }
  return { ok: true }
}

export function sameCompanyIds(a: readonly CompanyRef[], b: readonly CompanyRef[]): boolean {
  if (a.length !== b.length) return false
  const left = a.map((company) => company.orgId).sort()
  const right = b.map((company) => company.orgId).sort()
  return left.every((id, index) => id === right[index])
}

export interface AccountDb {
  memberships: (userId: string) => Promise<AccountCompany[]>
  removeFiles: (orgId: string) => Promise<void>
  deleteOrganization: (orgId: string) => Promise<void>
  deleteMembership: (orgId: string, userId: string) => Promise<void>
  deleteAuthUser: (userId: string) => Promise<void>
}

export type DeletionResult = { ok: true } | { ok: false, status: 400 | 403 | 409, message: string }

/**
 * Delete only the signed-in user. `userId` comes from their token, never from
 * the request body. Protected companies are refused before any row is removed.
 */
export async function executeAccountDeletion(
  db: AccountDb,
  userId: string,
  input: { confirm?: unknown, companyNames?: unknown },
): Promise<DeletionResult> {
  const plan = planAccountDeletion(await db.memberships(userId))
  if (!plan.ok) return plan
  const confirmed = confirmDeletion(plan, input)
  if (!confirmed.ok) return { ok: false, status: 400, message: confirmed.message }

  const again = planAccountDeletion(await db.memberships(userId))
  if (!again.ok) return again
  if (!sameCompanyIds(again.deleteCompanies, plan.deleteCompanies) || !sameCompanyIds(again.leaveCompanies, plan.leaveCompanies)) {
    return { ok: false, status: 409, message: 'Your team changed. Close this and try again.' }
  }

  const touched = [...again.deleteCompanies, ...again.leaveCompanies]
  for (const company of touched) {
    const guard = deletionGuard(company.orgId)
    if (!guard.allowed) return { ok: false, status: 403, message: guard.message }
  }

  // Rows first. Storage is removed only after those deletes succeed, and a
  // storage failure does not undo them. A failed database delete never leaves
  // the company in place with its files already gone.
  for (const company of again.deleteCompanies) {
    await db.deleteOrganization(company.orgId)
  }
  for (const company of again.leaveCompanies) {
    await db.deleteMembership(company.orgId, userId)
  }
  await db.deleteAuthUser(userId)
  for (const company of again.deleteCompanies) {
    try {
      await db.removeFiles(company.orgId)
    } catch (error) {
      console.error('[account] file cleanup failed', error instanceof Error ? error.message : error)
    }
  }
  return { ok: true }
}
