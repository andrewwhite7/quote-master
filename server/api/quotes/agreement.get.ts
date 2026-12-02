// A short-lived download link for a quote's signed agreement PDF (team only).
// ?orgId=&quoteId=  →  { url }
export default defineEventHandler(async (event) => {
  const { orgId, quoteId } = getQuery(event) as { orgId?: string, quoteId?: string }
  if (!isUuid(orgId) || typeof quoteId !== 'string' || !quoteId) throw createError({ statusCode: 400, statusMessage: 'Missing quote' })
  await caller(event, orgId)
  const db = adminClient()
  const path = `${orgId}/${quoteId}.pdf`
  let signed = await db.storage.from('agreements').createSignedUrl(path, 120)
  if (signed.error) {
    // Not made yet (e.g. approved in person while offline): make it now, without emailing.
    const { data: q } = await db.from('quotes').select('data').eq('org_id', orgId).eq('id', quoteId).maybeSingle()
    if (!(q?.data as { approval?: unknown })?.approval) throw createError({ statusCode: 409, statusMessage: 'This quote hasn’t been approved yet' })
    const org = await getOrg(orgId)
    const { data: num } = await db.from('quotes').select('number').eq('org_id', orgId).eq('id', quoteId).single()
    const pdf = await buildAgreementPdf({ business: org.business, settings: org.settings, quote: { ...(q!.data as QuoteData), number: num!.number } })
    const up = await db.storage.from('agreements').upload(path, pdf, { contentType: 'application/pdf', upsert: true })
    if (up.error) throw createError({ statusCode: 500, statusMessage: up.error.message })
    signed = await db.storage.from('agreements').createSignedUrl(path, 120)
  }
  if (signed.error || !signed.data) throw createError({ statusCode: 500, statusMessage: 'Couldn’t open the agreement' })
  return { url: signed.data.signedUrl }
})
