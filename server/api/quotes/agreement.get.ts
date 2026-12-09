// A short-lived download link for a quote's signed agreement PDF (team only).
// The file is created once and never rebuilt. ?orgId=&quoteId=  →  { url }
export default defineEventHandler(async (event) => {
  const { orgId, quoteId } = getQuery(event) as { orgId?: string, quoteId?: string }
  if (!isUuid(orgId) || typeof quoteId !== 'string' || !quoteId) throw createError({ statusCode: 400, statusMessage: 'Missing quote' })
  await caller(event, orgId)
  const { path } = await ensureAgreementPdf(orgId, quoteId)
  const signed = await adminClient().storage.from('agreements').createSignedUrl(path, 120)
  if (signed.error || !signed.data) throw createError({ statusCode: 500, statusMessage: 'Couldn’t open the agreement' })
  return { url: signed.data.signedUrl }
})
