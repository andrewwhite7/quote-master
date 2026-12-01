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
  if (JSON.stringify(body.snapshot ?? '').length > 300_000) throw createError({ statusCode: 413, statusMessage: 'Quote is too large to send' })
  const snapshot = stripPrivate(body.snapshot)
  if (!isSnapshot(snapshot)) throw createError({ statusCode: 400, statusMessage: 'Bad quote' })

  const { user } = await caller(event, orgId)
  const db = adminClient()

  const { data: quote } = await db.from('quotes').select('id, data').eq('org_id', orgId).eq('id', quoteId).eq('deleted', false).maybeSingle()
  if (!quote) throw createError({ statusCode: 409, statusMessage: 'This quote hasn’t finished saving yet. Try again in a moment.' })
  if ((quote.data as { approval?: unknown }).approval) {
    // Already approved: keep showing exactly what was signed.
    const { data: link } = await db.from('quote_links').select('token').eq('org_id', orgId).eq('quote_id', quoteId).maybeSingle()
    if (link) return { token: link.token, url: `${getRequestURL(event).origin}/s/${link.token}` }
  }

  const hash = sha256(stableStringify(snapshot))
  const { data: existing } = await db.from('quote_links').select('token').eq('org_id', orgId).eq('quote_id', quoteId).maybeSingle()
  const token = existing?.token ?? newToken()
  const { error } = await db.from('quote_links').upsert({
    token, org_id: orgId, quote_id: quoteId, snapshot, snapshot_hash: hash,
    created_by: user.id, updated_at: new Date().toISOString(), revoked: false,
  }, { onConflict: 'token' })
  if (error) throw createError({ statusCode: 500, statusMessage: error.message })

  await db.from('quote_events').insert({ org_id: orgId, quote_id: quoteId, token, type: 'sent', detail: { by: user.id, hash } })
  return { token, url: `${getRequestURL(event).origin}/s/${token}` }
})
