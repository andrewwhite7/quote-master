// Create (or refresh) the customer link for a quote. One link per quote: the
// same short URL always shows the version you sent most recently.
//
// Body: { orgId, quoteId, snapshot }  →  { token, url }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, quoteId?: string, snapshot?: unknown }>(event)
  const { orgId, quoteId } = body ?? {}
  if (!isUuid(orgId) || typeof quoteId !== 'string' || !quoteId || quoteId.length > 64) {
    throw createError({ statusCode: 400, statusMessage: 'Missing quote' })
  }
  const { user } = await caller(event, orgId)
  const { token, url } = await upsertLink(event, orgId, quoteId, body.snapshot, user.id)
  return { token, url }
})
