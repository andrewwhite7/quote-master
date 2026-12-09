// A customer approves and signs from their link.
//
// The record kept (ESIGN/UETA: intent, consent, association, retention):
// typed name + drawn signature, explicit consent to sign electronically, time,
// IP, device, and the SHA-256 of the exact version shown. The total is worked
// out here from the saved snapshot; whatever the browser says is ignored.
//
// Body: { optionId, addOnIds, signedName, signature (PNG data URL), consent: true, hash }
import { clampCustomerName } from '#shared/utils/names'

export default defineEventHandler(async (event) => {
  const token = getRouterParam(event, 'token') ?? ''
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) throw createError({ statusCode: 404, statusMessage: 'Quote not found' })
  const body = await readBody<{ optionId?: string, addOnIds?: unknown, signedName?: string, signature?: string, consent?: boolean, hash?: string }>(event)

  const signedName = clampCustomerName(String(body?.signedName ?? ''))
  const signature = String(body?.signature ?? '')
  if (signedName.length < 2) throw createError({ statusCode: 400, statusMessage: 'Type your full name' })
  if (body?.consent !== true) throw createError({ statusCode: 400, statusMessage: 'Please agree to sign electronically' })
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature) || signature.length > 400_000) {
    throw createError({ statusCode: 400, statusMessage: 'Please sign in the box' })
  }

  const db = adminClient()
  const { data: link } = await db.from('quote_links').select('*').eq('token', token).maybeSingle()
  if (!link || link.revoked) throw createError({ statusCode: 404, statusMessage: 'Quote not found' })
  if (body?.hash !== link.snapshot_hash) {
    throw createError({ statusCode: 409, statusMessage: 'This quote was just updated. Reload the page to see the latest version.' })
  }
  const snap = link.snapshot as Snapshot
  const contentProblem = snapshotProblem(snap)
  if (contentProblem) throw createError({ statusCode: 409, statusMessage: `This quote needs to be corrected before it can be approved. ${contentProblem}` })
  const option = snap.o.find((o) => o.id === body?.optionId)
  if (!option) throw createError({ statusCode: 400, statusMessage: 'Choose an option' })
  const addOnIds = Array.isArray(body?.addOnIds) ? body!.addOnIds.filter((x): x is string => typeof x === 'string' && snap.a.some((a) => a.id === x)) : []
  const total = optionPrice(option) + snap.a.filter((a) => addOnIds.includes(a.id)).reduce((s, a) => s + a.price, 0)

  const { data: quote } = await db.from('quotes').select('data, deleted, updated_at').eq('org_id', link.org_id).eq('id', link.quote_id).maybeSingle()
  if (!quote || quote.deleted) throw createError({ statusCode: 410, statusMessage: 'This quote is no longer available' })
  const data = quote.data as Record<string, unknown> & { status?: string, approval?: unknown, addOns?: Array<{ id: string, selected: boolean }> }
  if (data.approval) throw createError({ statusCode: 409, statusMessage: 'This quote has already been approved' })
  if (data.status === 'declined') throw createError({ statusCode: 409, statusMessage: 'This quote was declined and can no longer be approved. Ask us for a new version.' })
  if (customerQuoteHash(quote.data) !== customerQuoteHash(link.snapshot)) {
    throw createError({ statusCode: 409, statusMessage: 'This quote was updated after this link was sent. Ask us to send the latest version.' })
  }
  if (quoteLinkExpired(link)) throw createError({ statusCode: 410, statusMessage: 'This quote has expired. Ask us for an updated quote.' })

  const { ip, userAgent } = clientInfo(event)
  const at = new Date().toISOString()
  const approval = {
    optionId: option.id, addOnIds, total, signedName, signature, at,
    via: 'link', consent: CONSENT_TEXT, hash: link.snapshot_hash, ip, userAgent,
    showItems: (snap as { si?: boolean }).si === true,
  }

  const detail = { optionId: option.id, optionName: option.name, addOnIds, total, signedName, signature, consent: CONSENT_TEXT, hash: link.snapshot_hash, at }
  const { data: saved, error } = await db.rpc('approve_quote_once', {
    p_org_id: link.org_id,
    p_quote_id: link.quote_id,
    p_token: token,
    p_approval: approval,
    p_add_on_ids: addOnIds,
    p_ip: ip,
    p_user_agent: userAgent,
    p_detail: detail,
  })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not save your approval. Please try again.' })
  if (!saved) throw createError({ statusCode: 409, statusMessage: 'This quote has already been approved or is no longer available.' })

  // Awaited (not fire-and-forget): Vercel can stop the function once it responds.
  // Failures are logged, never shown to the customer; the approval is already saved.
  const who = (data as { customer?: { name?: string } }).customer?.name || signedName
  const { data: num } = await db.from('quotes').select('number').eq('org_id', link.org_id).eq('id', link.quote_id).single()
  await Promise.all([
    deliverAgreement(link.org_id, link.quote_id).catch((e) => console.error('[agreement] failed:', (e as Error).message)),
    notifyTeam(link.org_id, link.quote_id,
      `Approved: ${who} - quote #${num?.number ?? ''} - ${usd(total)}`,
      `<p style="margin:0 0 12px"><strong>${esc(who)}</strong> approved and signed quote #${esc(num?.number ?? '')}.</p>
       <p style="margin:0 0 6px">${esc(option.name)}${addOnIds.length ? ` + ${addOnIds.length} extra${addOnIds.length > 1 ? 's' : ''}` : ''}</p>
       <p style="margin:0;font-size:20px;font-weight:800;color:#0f9d6b">${esc(usd(total))}</p>`,
      `${who} approved quote #${num?.number ?? ''} (${option.name}) for ${usd(total)}.`,
      link.created_by),
  ])

  return { approved: { optionId: option.id, addOnIds, total, signedName, at } }
})
