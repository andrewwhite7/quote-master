import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import { ExportError, runExport, type ExportDb } from '../utils/dataExport'
import { claimedOfficeOrgId } from '../utils/team'

// Owner and admin only. A company id on the request is accepted only when
// the caller has an active membership there. Reads use that user's RLS client.

function bearerToken(event: H3Event): string {
  const token = getHeader(event, 'authorization')?.match(/^Bearer (\S+)$/i)?.[1]
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  return token
}

function userClient(token: string): SupabaseClient {
  const pub = useRuntimeConfig().public.supabase as { url?: string, key?: string }
  if (!pub?.url || !pub?.key) throw createError({ statusCode: 500, statusMessage: 'Server is missing Supabase settings' })
  return createClient(pub.url, pub.key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
}

async function signedInUser(db: SupabaseClient, token: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await db.auth.getUser(token).catch((err: unknown) => ({ data: null, error: err }))
    if (!error && data?.user) return data.user
    const status = (error as { status?: number, code?: string } | null)?.status
    const code = (error as { code?: string } | null)?.code
    const rejected = !error || status === 400 || status === 401 || status === 403
      || code === 'bad_jwt' || code === 'session_not_found' || code === 'session_expired' || code === 'user_not_found'
    if (rejected) throw createError({ statusCode: 401, statusMessage: 'Your session expired. Sign in again.' })
  }
  throw createError({ statusCode: 503, statusMessage: 'Could not verify your session. Please try again.' })
}

export default defineEventHandler(async (event) => {
  const token = bearerToken(event)
  const db = userClient(token)
  const user = await signedInUser(db, token)
  const preferredOrgId = await claimedOfficeOrgId(event) || undefined
  try {
    const zip = await runExport(db as unknown as ExportDb, user.id, preferredOrgId)
    const day = new Date().toISOString().slice(0, 10)
    setHeader(event, 'content-type', 'application/zip')
    setHeader(event, 'content-disposition', `attachment; filename="squatchflow-data-${day}.zip"`)
    setHeader(event, 'cache-control', 'no-store')
    return Buffer.from(zip)
  } catch (error) {
    if (error instanceof ExportError) throw createError({ statusCode: error.statusCode, statusMessage: error.message })
    throw error
  }
})
