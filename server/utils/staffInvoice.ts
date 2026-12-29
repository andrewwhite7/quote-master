import type { H3Event } from 'h3'

export interface StaffInvoiceRow {
  number: number
  data: Record<string, unknown> & {
    jobId?: string
    total?: number
    payments?: unknown
    payment?: unknown
    stripeDuplicates?: Array<{ sessionId: string }>
    customer?: { email?: string, name?: string }
  }
  deleted: boolean
  checkout_session_id: string | null
  terminal_payment_intent_id: string | null
}

/**
 * Signed-in member of this company, plus the invoice they may collect on.
 * Techs never send an invoice id: the assigned job is resolved on the server.
 */
export async function staffInvoice(event: H3Event, body: { orgId?: unknown, invoiceId?: unknown, jobId?: unknown }) {
  const orgId = body.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  const { role, user } = await caller(event, orgId)
  const db = adminClient()
  let invoiceId = typeof body.invoiceId === 'string' ? body.invoiceId : ''
  const jobId = typeof body.jobId === 'string' ? body.jobId : ''
  if (role === 'tech') {
    if (!jobId) throw createError({ statusCode: 403, statusMessage: 'Assigned job required' })
    const { data: job } = await db.from('jobs').select('data').eq('org_id', orgId).eq('id', jobId).eq('deleted', false).maybeSingle()
    if (job?.data?.assigneeId !== user.id) throw createError({ statusCode: 403, statusMessage: 'Assigned job required' })
    invoiceId = job.data.invoiceId
  }
  if (typeof invoiceId !== 'string' || !invoiceId) throw createError({ statusCode: 400, statusMessage: 'Missing invoice' })
  const { data: row } = await db.from('invoices')
    .select('number,data,deleted,checkout_session_id,terminal_payment_intent_id')
    .eq('org_id', orgId).eq('id', invoiceId).eq('deleted', false).maybeSingle()
  if (!row || (role === 'tech' && row.data.jobId !== jobId)) throw createError({ statusCode: 404, statusMessage: 'Invoice unavailable' })
  return { orgId, role, user, invoiceId, jobId, row: row as StaffInvoiceRow }
}
