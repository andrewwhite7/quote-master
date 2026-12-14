import { createError, getHeader, setResponseHeaders, type H3Event } from 'h3'
import { serverSupabaseClient } from '#supabase/server'
import { adminClient, isUuid } from './team'

// Never infer platform access from organization roles, email or user metadata.
export async function requirePlatformOwner(event: H3Event) {
  setResponseHeaders(event, {
    'cache-control': 'private, no-store',
    'x-robots-tag': 'noindex, nofollow',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  })
  const authorization = getHeader(event, 'authorization')
  const token = authorization?.match(/^Bearer (\S+)$/i)?.[1]
  const unauthorized = createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  if (authorization !== undefined && !token) throw unauthorized

  const client = await serverSupabaseClient(event)
  const { data, error } = await client.auth.getUser(token)
  if (error || !data.user) throw unauthorized
  const allowed = process.env.PLATFORM_ADMIN_USER_IDS?.split(',').map(id => id.trim()).filter(isUuid)
  if (!allowed?.includes(data.user.id)) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }
  return adminClient()
}
