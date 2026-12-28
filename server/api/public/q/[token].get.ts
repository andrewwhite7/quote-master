// What a customer's link shows. Public (no account), so it returns only the
// sent snapshot (no costs), the approval, a deposit fact if an invoice
// already has one, and after approval the customer-safe schedule / pay-link
// fields. It also records the view.
//
// Views by signed-in team members, repeat opens from the same device within
// 30 minutes, and ?preview=1 aren't counted.
import { financingPreviewFields, normalizeFinancingApplicationUrl } from '../../../../app/utils/financing'
import { depositFactFromInvoice, publicCustomerQuote } from '../../../../app/utils/estimatePresent'
import { publicHandoffFromRecords } from '../../../../app/utils/customerHandoff'
export default defineEventHandler(async (event) => {
  const token = getRouterParam(event, 'token') ?? ''
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) throw createError({ statusCode: 404, statusMessage: 'Quote not found' })
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'X-Robots-Tag', 'noindex')

  const db = adminClient()
  const { data: link } = await db.from('quote_links').select('*').eq('token', token).maybeSingle()
  if (!link || link.revoked) throw createError({ statusCode: 404, statusMessage: 'Quote not found' })
  const { data: quote } = await db.from('quotes').select('data, deleted, updated_at').eq('org_id', link.org_id).eq('id', link.quote_id).maybeSingle()
  if (!quote || quote.deleted) throw createError({ statusCode: 410, statusMessage: 'This quote is no longer available' })

  const quoteData = quote.data as { status?: string, approval?: { optionId: string, addOnIds: string[], total: number, signedName: string, at: string } }
  const approval = quoteData.approval
  const declined = quoteData.status === 'declined'
  const superseded = customerQuoteHash(quote.data) !== customerQuoteHash(link.snapshot)
  const { ip, userAgent } = clientInfo(event)

  const preview = getQuery(event).preview === '1' || await isTeamMember(event, link.org_id)
  if (!preview) {
    const since = new Date(Date.now() - 30 * 60_000).toISOString()
    const { count } = await db.from('quote_events').select('id', { count: 'exact', head: true })
      .eq('token', token).eq('type', 'viewed').eq('ip', ip).eq('user_agent', userAgent).gte('at', since)
    if (!count) {
      const now = new Date().toISOString()
      await db.from('quote_events').insert({ org_id: link.org_id, quote_id: link.quote_id, token, type: 'viewed', ip, user_agent: userAgent })
      await db.from('quote_links').update({
        view_count: link.view_count + 1, last_viewed_at: now, first_viewed_at: link.first_viewed_at ?? now,
      }).eq('token', token)
      const { data: q } = await db.from('quotes').select('view_count').eq('org_id', link.org_id).eq('id', link.quote_id).single()
      await db.from('quotes').update({ view_count: (q?.view_count ?? 0) + 1, last_viewed_at: now }).eq('org_id', link.org_id).eq('id', link.quote_id)
      // First time the customer opens it: let the team know (once per link).
      if (!link.view_count && !approval) {
        const d = quote.data as { number?: number, customer?: { name?: string } }
        const { data: num } = await db.from('quotes').select('number').eq('org_id', link.org_id).eq('id', link.quote_id).single()
        const who = d.customer?.name || 'Your customer'
        await notifyTeam(link.org_id, link.quote_id,
          `Viewed: ${who} opened quote #${num?.number ?? ''}`,
          `<p style="margin:0"><strong>${esc(who)}</strong> just opened quote #${esc(num?.number ?? '')}. Good time for a follow-up call.</p>`,
          `${who} just opened quote #${num?.number ?? ''}.`,
          link.created_by)
      }
    }
  }

  // The company's current logo and color, so a logo added after sending
  // still shows (the snapshot keeps what it had at send time).
  const { settings } = await getOrg(link.org_id)
  const look = orgLook(link.org_id, settings)
  const snap = link.snapshot as { b?: Record<string, unknown> }
  // Deposit lives on the invoice, which already exists in the database.
  // A missing invoice is "nothing requested", not a made-up amount.
  let deposit: { amount: number, due: number } | null = null
  let invoiceId = ''
  const { data: invRows, error: invError } = await db.from('invoices').select('id, data').eq('org_id', link.org_id).eq('deleted', false).eq('data->>quoteId', link.quote_id)
  if (!invError && Array.isArray(invRows)) {
    for (const row of invRows) {
      const rec = row as { id?: string, data?: unknown } | null
      if (!invoiceId && typeof rec?.id === 'string') invoiceId = rec.id
      const fact = depositFactFromInvoice(rec?.data)
      if (fact) { deposit = fact; invoiceId = typeof rec?.id === 'string' ? rec.id : invoiceId; break }
    }
  }
  // Schedule and pay-link fields are read-only extras for the approved
  // confirmation. Unapproved links stay as they were.
  let handoff = null as ReturnType<typeof publicHandoffFromRecords> | null
  if (approval) {
    const { data: jobRows } = await db.from('jobs').select('data').eq('org_id', link.org_id).eq('deleted', false).eq('data->>quoteId', link.quote_id).limit(5)
    const jobs = Array.isArray(jobRows) ? jobRows.map((row) => (row as { data?: unknown }).data).filter((d) => d && typeof d === 'object') as Array<Record<string, unknown>> : []
    const job = jobs.find((j) => j.status !== 'cancelled') ?? jobs[0]
    let payToken: string | null = null
    if (invoiceId) {
      const { data: payLink } = await db.from('invoice_links').select('token, revoked').eq('org_id', link.org_id).eq('invoice_id', invoiceId).maybeSingle()
      if (payLink && !payLink.revoked && typeof payLink.token === 'string') payToken = payLink.token
    }
    const snapCustomer = (snap as { c?: { address?: unknown } }).c
    handoff = publicHandoffFromRecords({
      job,
      payToken,
      fallbackAddress: snapCustomer?.address,
    })
  }
  const financingFields = financingPreviewFields(settings)
  // Re-check the live company URL on the server so a stale snapshot or a
  // hand-edited settings row cannot put a non-https link on the customer page.
  const safeApplyUrl = normalizeFinancingApplicationUrl(financingFields.financingApplicationUrl)
  const quotePayload = {
    ...snap,
    ...financingFields,
    b: { ...snap.b, brand: look.brand || snap.b?.brand, logo: look.logo },
  } as typeof snap & { financingApplicationUrl?: string }
  if (safeApplyUrl) quotePayload.financingApplicationUrl = safeApplyUrl
  else delete quotePayload.financingApplicationUrl
  return {
    quote: publicCustomerQuote(quotePayload),
    hash: link.snapshot_hash,
    approved: approval ? { optionId: approval.optionId, addOnIds: approval.addOnIds ?? [], total: approval.total, signedName: approval.signedName, at: approval.at } : null,
    deposit,
    handoff,
    declined,
    superseded: !approval && superseded,
    expiresAt: quoteLinkExpiresAt(link),
    // An approval is forever, even after the quote's validity ran out.
    expired: !approval && quoteLinkExpired(link),
  }
})
