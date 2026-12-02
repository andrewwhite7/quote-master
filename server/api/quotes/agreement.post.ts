// Make the signed agreement PDF for an approved quote, store it, and email it
// to the customer and the business (once; resend: true to send again).
// Called after an in-person approval syncs. Link approvals do this themselves.
//
// Body: { orgId, quoteId, resend? }  →  { emailed, alreadySent }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, quoteId?: string, resend?: boolean }>(event)
  const { orgId, quoteId } = body ?? {}
  if (!isUuid(orgId) || typeof quoteId !== 'string' || !quoteId) throw createError({ statusCode: 400, statusMessage: 'Missing quote' })
  const { user } = await caller(event, orgId)
  const r = await deliverAgreement(orgId, quoteId, { resend: body?.resend === true })
  // First delivery of an in-person approval: tell the team, same as a link approval.
  const { data: q } = !r.alreadySent && !body?.resend
    ? await adminClient().from('quotes').select('number, data').eq('org_id', orgId).eq('id', quoteId).maybeSingle()
    : { data: null }
  if (q && (q.data as QuoteData).approval) {
    const d = q.data as QuoteData
    const a = d.approval!
    const opt = d.options?.find((o) => o.id === a.optionId)
    const who = d.customer?.name || a.signedName
    const extras = a.addOnIds?.length ?? 0
    await notifyTeam(orgId, quoteId,
      `Approved: ${who} - quote #${q.number} - ${usd(a.total)}`,
      `<p style="margin:0 0 12px"><strong>${esc(who)}</strong> approved and signed quote #${esc(q.number)} in person.</p>
       <p style="margin:0 0 6px">${esc(opt?.name ?? '')}${extras ? ` + ${extras} extra${extras > 1 ? 's' : ''}` : ''}</p>
       <p style="margin:0;font-size:20px;font-weight:800;color:#0f9d6b">${esc(usd(a.total))}</p>`,
      `${who} approved quote #${q.number} (${opt?.name ?? ''}) in person for ${usd(a.total)}.`,
      user.id)
  }
  return { emailed: r.emailed, alreadySent: r.alreadySent }
})
