import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'

// Server-only Supabase client with the secret key. Bypasses row level
// security, so every route using it must check the caller's role first.
let admin: SupabaseClient | null = null
export function adminClient() {
  if (!admin) {
    // Filled by @nuxtjs/supabase from SUPABASE_URL / SUPABASE_SECRET_KEY.
    const cfg = useRuntimeConfig()
    const url = cfg.public.supabase.url
    const secret = (cfg.supabase as { secretKey?: string, serviceKey?: string }).secretKey || (cfg.supabase as { serviceKey?: string }).serviceKey
    if (!url || !secret) throw createError({ statusCode: 500, statusMessage: 'Server is missing Supabase settings' })
    admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } })
  }
  return admin
}

export type Role = 'owner' | 'admin' | 'tech'

async function verifiedUser(db: SupabaseClient, token: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    // Supabase can return an auth error or reject the request on a network failure.
    const { data, error } = await db.auth.getUser(token).catch((error: unknown) => ({ data: null, error }))
    if (!error && data?.user) return data.user

    const { status, code } = (error ?? {}) as { status?: number, code?: string }
    if (!error || status === 400 || status === 401 || status === 403
      || code === 'bad_jwt' || code === 'session_not_found' || code === 'session_expired' || code === 'user_not_found') {
      throw createError({ statusCode: 401, statusMessage: 'Your session expired. Sign in again.' })
    }
  }
  throw createError({ statusCode: 503, statusMessage: 'Could not verify your session. Please try again.' })
}

/**
 * The signed-in caller (from the Authorization: Bearer <access token> header)
 * and their active membership in the given company.
 */
export async function caller(event: H3Event, orgId: string) {
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const db = adminClient()
  const user = await verifiedUser(db, token)
  const { data: me } = await db.from('members').select('role, active')
    .eq('org_id', orgId).eq('user_id', user.id).maybeSingle()
  if (!me?.active) throw createError({ statusCode: 403, statusMessage: 'You are not on this team' })
  return { user, role: me.role as Role }
}

export async function requireManager(event: H3Event, orgId: string) {
  const c = await caller(event, orgId)
  if (c.role !== 'owner' && c.role !== 'admin') throw createError({ statusCode: 403, statusMessage: 'Only owners and admins can manage the team' })
  return c
}

/**
 * Owner or admin, in the company this account actually belongs to.
 * The company comes from the earliest active membership (same rule as the app),
 * never from a company id on the request. A different company id is rejected.
 */
export async function requireOffice(event: H3Event, denied = 'Only owners and admins can view reports') {
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const db = adminClient()
  const user = await verifiedUser(db, token)
  const { data, error } = await db.from('members')
    .select('org_id, role, active')
    .eq('user_id', user.id)
    .eq('active', true)
    .order('created_at', { ascending: true })
    .limit(1)
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not check your company. Please try again.' })
  const row = data?.[0] as { org_id?: string, role?: string, active?: boolean } | undefined
  if (!row?.active || typeof row.org_id !== 'string' || !row.org_id) {
    throw createError({ statusCode: 403, statusMessage: 'You are not on this team' })
  }
  const claimed = getQuery(event).orgId
  if (typeof claimed === 'string' && claimed.length > 0 && claimed !== row.org_id) {
    throw createError({ statusCode: 403, statusMessage: 'That company is not yours' })
  }
  if (row.role !== 'owner' && row.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: denied })
  }
  return { user, role: row.role as Role, orgId: row.org_id }
}

export const isUuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
export const isRole = (s: unknown): s is Role => s === 'owner' || s === 'admin' || s === 'tech'
