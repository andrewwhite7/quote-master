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

/**
 * The signed-in caller (from the Authorization: Bearer <access token> header)
 * and their active membership in the given company.
 */
export async function caller(event: H3Event, orgId: string) {
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const db = adminClient()
  const { data: { user }, error } = await db.auth.getUser(token)
  if (error || !user) throw createError({ statusCode: 401, statusMessage: 'Your session expired. Sign in again.' })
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

export const isUuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
export const isRole = (s: unknown): s is Role => s === 'owner' || s === 'admin' || s === 'tech'
