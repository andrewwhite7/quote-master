// A customer declines the current quote version from their public link.
export default defineEventHandler(async (event) => {
  const token = getRouterParam(event, 'token') ?? ''
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) throw createError({ statusCode: 404, statusMessage: 'Quote not found' })
  const body = await readBody<{ hash?: string }>(event)
  const db = adminClient()
  const { data: link } = await db.from('quote_links').select('*').eq('token', token).maybeSingle()
  if (!link || link.revoked) throw createError({ statusCode: 404, statusMessage: 'Quote not found' })
  if (body?.hash !== link.snapshot_hash) throw createError({ statusCode: 409, statusMessage: 'This quote was just updated. Reload the page to see the latest version.' })
  if (quoteLinkExpired(link)) throw createError({ statusCode: 410, statusMessage: 'This quote has expired. Ask us for an updated quote.' })

  const { data: quote } = await db.from('quotes').select('number, data, deleted, updated_at').eq('org_id', link.org_id).eq('id', link.quote_id).maybeSingle()
  if (!quote || quote.deleted) throw createError({ statusCode: 410, statusMessage: 'This quote is no longer available' })
  const data = quote.data as Record<string, unknown> & { status?: string, approval?: unknown, customer?: { name?: string } }
  if (data.approval) throw createError({ statusCode: 409, statusMessage: 'This quote has already been approved' })
  if (customerQuoteHash(quote.data) !== customerQuoteHash(link.snapshot)) {
    throw createError({ statusCode: 409, statusMessage: 'This quote was updated after this link was sent. Ask us to send the latest version.' })
  }
  if (data.status === 'declined') return { declined: true }

  const at = new Date().toISOString()
  const next = { ...data, status: 'declined', declinedAt: at, updatedAt: at }
  const { error } = await db.from('quotes').update({ data: next }).eq('org_id', link.org_id).eq('id', link.quote_id)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not decline this quote. Please try again.' })

  const { ip, userAgent } = clientInfo(event)
  await db.from('quote_events').insert({ org_id: link.org_id, quote_id: link.quote_id, token, type: 'declined', ip, user_agent: userAgent })
  const who = data.customer?.name || 'Customer'
  await notifyTeam(link.org_id, link.quote_id,
    `Declined: ${who} - quote #${quote.number ?? ''}`,
    `<p style="margin:0"><strong>${esc(who)}</strong> declined quote #${esc(quote.number ?? '')}.</p>`,
    `${who} declined quote #${quote.number ?? ''}.`,
    link.created_by)
  return { declined: true }
})
