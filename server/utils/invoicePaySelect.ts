/** PostgREST / Postgres error when a migration column is not on this database yet. */
export function missingDbColumn(error: { message?: string, code?: string } | null | undefined, column: string) {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`
  return text.includes(column) && /column|schema cache|does not exist|42703|PGRST204/i.test(text)
}

const WITH_TERMINAL = 'number, data, deleted, checkout_session_id, terminal_payment_intent_id'
const WITHOUT_TERMINAL = 'number, data, deleted, checkout_session_id'

export interface InvoicePayRow {
  number: number
  data: Record<string, unknown>
  deleted: boolean
  checkout_session_id: string | null
  terminal_payment_intent_id: string | null
}

/** Read an invoice for card collection. Works before the Terminal migration is applied. */
export async function selectInvoicePayRow(orgId: string, invoiceId: string, opts: { deleted?: boolean } = {}) {
  const db = adminClient()
  const read = async (columns: string) => {
    let q = db.from('invoices').select(columns).eq('org_id', orgId).eq('id', invoiceId)
    if (opts.deleted === false) q = q.eq('deleted', false)
    return q.maybeSingle()
  }
  const first = await read(WITH_TERMINAL)
  if (!first.error) {
    const row = first.data as InvoicePayRow | null
    if (row && row.terminal_payment_intent_id == null) row.terminal_payment_intent_id = row.terminal_payment_intent_id ?? null
    return { data: row, error: null }
  }
  if (!missingDbColumn(first.error, 'terminal_payment_intent_id')) return { data: null, error: first.error }
  const second = await read(WITHOUT_TERMINAL)
  const row = second.data as InvoicePayRow | null
  if (row) row.terminal_payment_intent_id = null
  return { data: row, error: second.error }
}
