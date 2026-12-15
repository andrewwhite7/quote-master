import { createError, getHeader, setHeader, setResponseHeaders, setResponseStatus, type H3Event } from 'h3'
import { serverSupabaseClient } from '#supabase/server'
import { platformStatusHtml } from './platformHtml'
import { adminClient, isUuid } from './team'

const DOCUMENT_STATUSES = new Set([401, 403, 502])

function requestWantsHtml(event: H3Event) {
  return /text\/html/i.test(getHeader(event, 'accept') ?? '')
}

function errorStatus(error: unknown) {
  if (!error || typeof error !== 'object') return null
  const statusCode = (error as { statusCode?: unknown }).statusCode
  return typeof statusCode === 'number' ? statusCode : null
}

// A thrown error on a browser navigation becomes the SPA shell. This route's
// CSP blocks that shell, so the visitor would see a blank page. Return a
// small document instead. Other clients still get the JSON error.
export async function withPlatformDocument<T>(event: H3Event, run: () => Promise<T>): Promise<T | string> {
  try {
    return await run()
  } catch (error) {
    const statusCode = errorStatus(error)
    if (statusCode == null || !DOCUMENT_STATUSES.has(statusCode) || !requestWantsHtml(event)) throw error
    setResponseStatus(event, statusCode)
    setHeader(event, 'content-type', 'text/html; charset=utf-8')
    return platformStatusHtml(statusCode)
  }
}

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
