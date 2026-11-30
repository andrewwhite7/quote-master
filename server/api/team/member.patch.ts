// Change a teammate's role, or deactivate / reactivate them.
// Deactivated people lose all access immediately (row level security checks
// `active` on every request) but their past quotes stay.
//
// Body: { orgId, userId, role?: 'admin' | 'tech', active?: boolean }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, userId?: string, role?: string, active?: boolean }>(event)
  const { orgId, userId, role, active } = body ?? {}
  if (!isUuid(orgId) || !isUuid(userId)) throw createError({ statusCode: 400, statusMessage: 'Missing company or person' })
  if (role !== undefined && role !== 'admin' && role !== 'tech') throw createError({ statusCode: 400, statusMessage: 'Role must be admin or tech' })
  if (active !== undefined && typeof active !== 'boolean') throw createError({ statusCode: 400, statusMessage: 'Bad active flag' })

  const me = await requireManager(event, orgId)
  if (userId === me.user.id) throw createError({ statusCode: 400, statusMessage: "You can't change your own access" })

  const db = adminClient()
  const { data: target } = await db.from('members').select('role').eq('org_id', orgId).eq('user_id', userId).maybeSingle()
  if (!target) throw createError({ statusCode: 404, statusMessage: 'Not on this team' })
  if (target.role === 'owner') throw createError({ statusCode: 403, statusMessage: "The owner's access can't be changed" })
  // Admins manage techs; only the owner manages admins or makes new ones.
  if (me.role !== 'owner' && (target.role === 'admin' || role === 'admin')) {
    throw createError({ statusCode: 403, statusMessage: 'Only the owner can change admins' })
  }

  const patch: Record<string, unknown> = {}
  if (role !== undefined) patch.role = role
  if (active !== undefined) patch.active = active
  if (!Object.keys(patch).length) return { ok: true }

  const { error } = await db.from('members').update(patch).eq('org_id', orgId).eq('user_id', userId)
  if (error) throw createError({ statusCode: 500, statusMessage: error.message })
  return { ok: true }
})
