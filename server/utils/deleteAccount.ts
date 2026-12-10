import type { SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import {
  deletionGuard,
  executeAccountDeletion,
  planAccountDeletion,
  type AccountCompany,
  type AccountDb,
  type AccountRole,
} from './accountDeletion'
import { removeCompanyFiles } from './companyFiles'
import { adminClient, isUuid } from './team'

type MemberRow = {
  org_id: string
  user_id: string
  role: string
  organizations?: { name: string } | { name: string }[] | null
}

function companyName(org: MemberRow['organizations']): string {
  if (!org) return 'Your company'
  const row = Array.isArray(org) ? org[0] : org
  return row?.name?.trim() || 'Your company'
}

function asRole(role: string): AccountRole {
  if (role === 'owner' || role === 'admin' || role === 'tech') return role
  return 'tech'
}

async function loadCompanies(db: SupabaseClient, userId: string): Promise<AccountCompany[]> {
  const { data, error } = await db.from('members')
    .select('org_id, user_id, role, organizations(name)')
    .eq('user_id', userId)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read your account. Try again.', data: { statusMessage: 'Could not read your account. Try again.' } })
  const rows = (data ?? []) as MemberRow[]
  if (!rows.length) return []

  const orgIds = [...new Set(rows.map((row) => row.org_id))]
  const { data: teammates, error: teamError } = await db.from('members')
    .select('org_id, user_id, role')
    .in('org_id', orgIds)
  if (teamError) throw createError({ statusCode: 500, statusMessage: 'Could not read your account. Try again.', data: { statusMessage: 'Could not read your account. Try again.' } })

  const others = (teammates ?? []) as { org_id: string, user_id: string, role: string }[]
  return rows.map((row) => ({
    orgId: row.org_id,
    name: companyName(row.organizations),
    role: asRole(row.role),
    others: others
      .filter((member) => member.org_id === row.org_id && member.user_id !== userId)
      .map((member) => ({ role: asRole(member.role) })),
  }))
}

function httpError(status: number, message: string) {
  return createError({ statusCode: status, statusMessage: message, data: { statusMessage: message } })
}

/** The signed-in caller. The user id always comes from the access token. */
export async function signedInUser(event: H3Event) {
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw httpError(401, 'Sign in first')
  const db = adminClient()
  const { data: { user }, error } = await db.auth.getUser(token)
  if (error || !user || !isUuid(user.id)) throw httpError(401, 'Your session expired. Sign in again.')
  return { user, db }
}

function accountDb(db: SupabaseClient): AccountDb {
  return {
    memberships: (userId) => loadCompanies(db, userId),
    removeFiles: (orgId) => removeCompanyFiles(db, orgId),
    deleteOrganization: async (orgId) => {
      const guard = deletionGuard(orgId)
      if (!guard.allowed) throw httpError(guard.status, guard.message)
      // Child rows cascade from organizations: members (the profile), quotes,
      // catalog_items, templates, customers, quote_links, quote_events, jobs,
      // invoices, invoice_links, stripe_events, equipment, photos, warranties.
      // created_by / updated_by point at auth.users with ON DELETE SET NULL.
      // TODO(#239): When company_billing exists, cancel this company's Stripe
      // subscription here before the organization row is deleted. This branch
      // does not read company_billing and does not call Stripe.
      const { error } = await db.from('organizations').delete().eq('id', orgId)
      if (error) throw new Error(error.message)
    },
    deleteMembership: async (orgId, userId) => {
      const guard = deletionGuard(orgId)
      if (!guard.allowed) throw httpError(guard.status, guard.message)
      // The member row is the profile (name, phone, bio). Only this user's row.
      const { error } = await db.from('members').delete().eq('org_id', orgId).eq('user_id', userId)
      if (error) throw new Error(error.message)
    },
    deleteAuthUser: async (userId) => {
      const { error } = await db.auth.admin.deleteUser(userId)
      if (error && !/not found/i.test(error.message)) throw new Error(error.message)
    },
  }
}

export async function previewAccountDeletion(db: SupabaseClient, userId: string) {
  const plan = planAccountDeletion(await loadCompanies(db, userId))
  if (!plan.ok) {
    if (plan.status === 403) throw httpError(403, plan.message)
    return { blocked: plan.message, deleteCompanies: [], leaveCompanies: [] }
  }
  return { blocked: null, deleteCompanies: plan.deleteCompanies, leaveCompanies: plan.leaveCompanies }
}

export async function deleteOwnAccount(db: SupabaseClient, userId: string, input: { confirm?: unknown, companyNames?: unknown }) {
  try {
    const result = await executeAccountDeletion(accountDb(db), userId, input)
    if (!result.ok) throw httpError(result.status, result.message)
    return { ok: true as const }
  } catch (error) {
    if (typeof error === 'object' && error && 'statusCode' in error) throw error
    console.error('[account] delete failed', error instanceof Error ? error.message : error)
    throw httpError(500, 'Could not delete your account. Try again.')
  }
}
