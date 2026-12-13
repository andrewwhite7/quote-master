import { isRemovedMember } from '../../utils/onboarding'

// Is the signed-in user a removed member (has membership rows, none active)?
// The client can't read inactive rows (RLS needs an active role), so ask here.
export default defineEventHandler(async (event) => {
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const db = adminClient()
  const { data: { user }, error } = await db.auth.getUser(token)
  if (error || !user) throw createError({ statusCode: 401, statusMessage: 'Your session expired. Sign in again.' })
  return { removed: await isRemovedMember(db as unknown as Parameters<typeof isRemovedMember>[0], user.id) }
})
