export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, code?: string }>(event)
  if (!isUuid(body?.orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  const { user } = await requireBillingManager(event, body.orgId)
  const code = typeof body.code === 'string' ? body.code.trim() : ''
  const { data, error } = await adminClient().rpc('redeem_comp_code', {
    p_org: body.orgId, p_user: user.id, p_code: code.length <= 128 ? code : '',
  })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not redeem code. Try again later.' })
  if (data === 'limited') throw createError({ statusCode: 429, statusMessage: 'Too many attempts. Try again in 15 minutes.' })
  if (data !== 'redeemed') throw createError({ statusCode: 400, statusMessage: 'This code is invalid, expired or already used.' })
  return { comped: true }
})
