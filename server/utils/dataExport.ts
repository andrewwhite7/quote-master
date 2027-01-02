import { csvDocument, isoDate, money } from './exportCsv'
import { zipStored } from './exportZip'

// One ZIP of the signed-in company's books.
//
// There is no payments table: each payment is stored on its invoice
// (`payments`, plus the older single `payment` field). Photos and attachments
// stay out of this download. There is no company audit log; quote_events is
// per-quote customer activity and is not an export record.
//
// The company id comes from the caller's own membership. Every read is
// filtered by that id, and rows for any other company are dropped even if a
// query returned them.

const PAGE = 1000
const CAP = 50_000

export const EXPORT_FILE_NAMES = [
  'customers.csv',
  'pricebook.csv',
  'quotes.csv',
  'quote_lines.csv',
  'jobs.csv',
  'invoices.csv',
  'payments.csv',
  'warranties.csv',
] as const

export class ExportError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.name = 'ExportError'
    this.statusCode = statusCode
  }
}

export interface SyncRow {
  org_id: string
  id: string
  data: unknown
  number: number | null
  status: string | null
  scheduled_date: string | null
  created_at: string | null
  updated_at: string | null
  hcp_sku: string | null
  deleted: boolean
}

interface QueryError { message?: string, code?: string }
interface QueryResult { data: unknown[] | null, error: QueryError | null }

export interface ExportQuery {
  select(columns: string): ExportQuery
  eq(column: string, value: unknown): ExportQuery
  order(column: string, options: { ascending: boolean }): ExportQuery
  limit(count: number): PromiseLike<QueryResult>
  range(from: number, to: number): PromiseLike<QueryResult>
}

export interface ExportDb {
  from(table: string): ExportQuery
}

export interface ExportBundle {
  orgId: string
  customers: SyncRow[]
  catalog: SyncRow[]
  quotes: SyncRow[]
  jobs: SyncRow[]
  invoices: SyncRow[]
  warranties: SyncRow[]
}

interface MemberRow {
  org_id: string
  user_id: string
  role: string
  active: boolean
  created_at: string
}

const SOURCES: { key: keyof Omit<ExportBundle, 'orgId'>, table: string, columns: string }[] = [
  { key: 'customers', table: 'customers', columns: 'org_id,id,data,deleted,created_at,updated_at' },
  { key: 'catalog', table: 'catalog_items', columns: 'org_id,id,data,deleted,hcp_sku,created_at,updated_at' },
  { key: 'quotes', table: 'quotes', columns: 'org_id,id,number,data,status,deleted,created_at,updated_at' },
  { key: 'jobs', table: 'jobs', columns: 'org_id,id,data,status,scheduled_date,deleted,created_at,updated_at' },
  { key: 'invoices', table: 'invoices', columns: 'org_id,id,number,data,status,deleted,created_at,updated_at' },
  { key: 'warranties', table: 'warranties', columns: 'org_id,id,data,deleted,created_at,updated_at' },
]

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function boolText(value: unknown): string {
  if (value === true) return 'true'
  if (value === false) return 'false'
  return ''
}

function pickDate(data: Record<string, unknown>, key: string, fallback: string | null): string {
  const fromData = data[key]
  if (typeof fromData === 'string' && fromData.trim()) {
    const iso = isoDate(fromData)
    if (iso) return iso
  }
  return fallback ? isoDate(fallback) : ''
}

function customerOf(data: Record<string, unknown>): { name: string, phone: string, email: string, address: string } {
  const customer = record(data.customer) ?? {}
  return {
    name: text(customer.name),
    phone: text(customer.phone),
    email: text(customer.email),
    address: text(customer.address),
  }
}

function termCell(data: Record<string, unknown>, key: string): string {
  if (!Object.prototype.hasOwnProperty.call(data, key)) return ''
  const value = data[key]
  if (value === null) return 'lifetime'
  return numText(value)
}

function lineTotal(qty: unknown, price: unknown): string {
  if (typeof qty !== 'number' || typeof price !== 'number') return ''
  if (!Number.isFinite(qty) || !Number.isFinite(price)) return ''
  return money(qty * price)
}

function itemsTotal(items: unknown[]): string {
  let sum = 0
  let any = false
  for (const raw of items) {
    const item = record(raw)
    if (!item || typeof item.qty !== 'number' || typeof item.price !== 'number') continue
    if (!Number.isFinite(item.qty) || !Number.isFinite(item.price)) continue
    sum += item.qty * item.price
    any = true
  }
  return any ? money(sum) : ''
}

function itemSummary(items: unknown[]): string {
  const parts: string[] = []
  for (const raw of items) {
    const item = record(raw)
    if (!item) continue
    const name = text(item.name).trim()
    if (!name) continue
    const qty = typeof item.qty === 'number' && Number.isFinite(item.qty) ? item.qty : 1
    parts.push(`${name} x ${qty}`)
  }
  return parts.join('; ')
}

function paymentKey(payment: Record<string, unknown>): string {
  if (typeof payment.id === 'string' && payment.id) return `id:${payment.id}`
  const stripe = record(payment.stripe)
  const sessionId = stripe ? text(stripe.sessionId) : ''
  if (sessionId) return `stripe:${sessionId}`
  return `at:${text(payment.at)}|${text(payment.method)}|${text(payment.amount)}`
}

/** Payments on one invoice. The list wins over the legacy single payment when both share a key. */
export function invoicePayments(data: Record<string, unknown>): Record<string, unknown>[] {
  const listed = list(data.payments).map(record).filter((row): row is Record<string, unknown> => !!row)
  const single = record(data.payment)
  const seen = new Set<string>()
  const merged: Record<string, unknown>[] = []
  for (const payment of single ? [...listed, single] : listed) {
    const key = paymentKey(payment)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(payment)
  }
  merged.sort((a, b) => text(a.at).localeCompare(text(b.at)) || paymentKey(a).localeCompare(paymentKey(b)))
  return merged
}

function paidTotal(payments: Record<string, unknown>[]): number {
  let sum = 0
  for (const payment of payments) {
    if (typeof payment.voidedAt === 'string' && payment.voidedAt) continue
    if (typeof payment.amount === 'number' && Number.isFinite(payment.amount)) sum += payment.amount
  }
  return sum
}

export function keptRows(rows: SyncRow[], orgId: string): SyncRow[] {
  return rows.filter(row => row.org_id === orgId && row.deleted !== true)
}

function asSyncRow(raw: unknown): SyncRow | null {
  const row = record(raw)
  if (!row || typeof row.org_id !== 'string' || !row.org_id || typeof row.id !== 'string' || !row.id) return null
  return {
    org_id: row.org_id,
    id: row.id,
    data: row.data,
    number: typeof row.number === 'number' && Number.isFinite(row.number) ? row.number : null,
    status: typeof row.status === 'string' ? row.status : null,
    scheduled_date: typeof row.scheduled_date === 'string' ? row.scheduled_date : null,
    created_at: typeof row.created_at === 'string' ? row.created_at : null,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : null,
    hcp_sku: typeof row.hcp_sku === 'string' ? row.hcp_sku : null,
    deleted: row.deleted === true,
  }
}

function asMember(raw: unknown): MemberRow | null {
  const row = record(raw)
  if (!row || typeof row.org_id !== 'string' || typeof row.user_id !== 'string' || typeof row.role !== 'string') return null
  return {
    org_id: row.org_id,
    user_id: row.user_id,
    role: row.role,
    active: row.active === true,
    created_at: typeof row.created_at === 'string' ? row.created_at : '',
  }
}

function missingColumn(error: QueryError, column: string): boolean {
  return (error.message ?? '').includes(column)
}

async function loadTable(db: ExportDb, orgId: string, table: string, columns: string): Promise<SyncRow[]> {
  const rows: SyncRow[] = []
  for (let from = 0; from < CAP; from += PAGE) {
    const { data, error } = await db.from(table)
      .select(columns)
      .eq('org_id', orgId)
      .eq('deleted', false)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) {
      if (rows.length === 0 && table === 'catalog_items' && columns.includes('hcp_sku') && missingColumn(error, 'hcp_sku')) {
        return loadTable(db, orgId, table, columns.replace(',hcp_sku', ''))
      }
      throw new ExportError(500, 'Could not export your data. Try again.')
    }
    const batch = Array.isArray(data) ? data : []
    for (const raw of batch) {
      const row = asSyncRow(raw)
      if (row && row.org_id === orgId && !row.deleted) rows.push(row)
    }
    if (batch.length < PAGE) return rows
  }
  throw new ExportError(413, 'This export is too large to download in one file.')
}

/**
 * The caller's company. A requested org id is used only when this user has an
 * active membership there. Otherwise the earliest active membership is used,
 * matching older clients that do not send a company id.
 * Rows are filtered to this user even when the query result is wider.
 */
export async function companyForUser(db: ExportDb, userId: string, preferredOrgId?: string): Promise<{ orgId: string, role: string }> {
  const { data, error } = await db.from('members')
    .select('org_id,user_id,role,active,created_at')
    .eq('user_id', userId)
    .eq('active', true)
    .order('created_at', { ascending: true })
    .limit(20)
  if (error) throw new ExportError(503, 'Could not check your company. Please try again.')
  const mine = (Array.isArray(data) ? data : [])
    .map(asMember)
    .filter((row): row is MemberRow => !!row && row.user_id === userId && row.active && row.org_id.length > 0)
    .sort((a, b) => (a.created_at || '9999').localeCompare(b.created_at || '9999'))
  const claimed = typeof preferredOrgId === 'string' ? preferredOrgId.trim() : ''
  const row = claimed ? mine.find((item) => item.org_id === claimed) : mine[0]
  if (claimed && !row) throw new ExportError(403, 'That company is not yours')
  if (!row) throw new ExportError(403, 'You are not on this team')
  return { orgId: row.org_id, role: row.role }
}

export async function loadExportBundle(db: ExportDb, orgId: string): Promise<ExportBundle> {
  const bundle = { orgId, customers: [], catalog: [], quotes: [], jobs: [], invoices: [], warranties: [] } as ExportBundle
  for (const source of SOURCES) {
    bundle[source.key] = await loadTable(db, orgId, source.table, source.columns)
  }
  return bundle
}

function customerRows(rows: SyncRow[]): string[][] {
  return rows.map((row) => {
    const data = record(row.data) ?? {}
    return [
      row.id,
      text(data.name),
      text(data.phone),
      text(data.email),
      text(data.address),
      text(data.notes),
      pickDate(data, 'createdAt', row.created_at),
      pickDate(data, 'updatedAt', row.updated_at),
    ]
  })
}

function catalogRows(rows: SyncRow[]): string[][] {
  const out: string[][] = []
  for (const row of rows) {
    const data = record(row.data) ?? {}
    const sku = text(data.sku) || row.hcp_sku || ''
    const shared = [
      row.id,
      text(data.category),
      text(data.name),
      text(data.customerName),
      text(data.description),
      sku,
      text(data.unit),
    ]
    const tail = [
      text(data.warranty),
      termCell(data, 'warrantyMonths'),
      pickDate(data, 'createdAt', row.created_at),
      pickDate(data, 'updatedAt', row.updated_at),
    ]
    const variants = list(data.variants).map(record).filter((item): item is Record<string, unknown> => !!item)
    if (variants.length === 0) {
      out.push([...shared, money(data.price), money(data.cost), '', '', ...tail])
      continue
    }
    for (const variant of variants) {
      out.push([
        ...shared,
        money(variant.price),
        money(variant.cost),
        text(variant.id),
        text(variant.name),
        ...tail,
      ])
    }
  }
  return out
}

function quoteRows(rows: SyncRow[]): string[][] {
  return rows.map((row) => {
    const data = record(row.data) ?? {}
    const customer = customerOf(data)
    const approval = record(data.approval)
    return [
      row.id,
      numText(row.number ?? data.number),
      text(row.status) || text(data.status),
      text(data.title),
      pickDate(data, 'createdAt', row.created_at),
      pickDate(data, 'updatedAt', row.updated_at),
      text(data.customerId),
      customer.name,
      customer.phone,
      customer.email,
      customer.address,
      text(data.note),
      boolText(data.showItems),
      approval ? text(approval.optionId) : '',
      approval ? money(approval.total) : '',
      approval ? isoDate(approval.at) : '',
      approval ? text(approval.signedName) : '',
      pickDate(data, 'declinedAt', null),
    ]
  })
}

function quoteLineRows(rows: SyncRow[]): string[][] {
  const out: string[][] = []
  for (const row of rows) {
    const data = record(row.data) ?? {}
    const quoteNumber = numText(row.number ?? data.number)
    for (const rawOption of list(data.options)) {
      const option = record(rawOption)
      if (!option) continue
      const items = list(option.items).map(record).filter((item): item is Record<string, unknown> => !!item)
      const head = [row.id, quoteNumber, text(option.id), text(option.tier), text(option.name)]
      if (items.length === 0) {
        const blank = Array.from({ length: 9 }, () => '')
        blank[0] = 'option'
        out.push([...head, ...blank])
        continue
      }
      for (const item of items) {
        const qty = typeof item.qty === 'number' ? item.qty : null
        out.push([
          ...head,
          'item',
          text(item.id),
          text(item.name),
          text(item.description),
          qty === null ? '' : numText(qty),
          money(item.price),
          qty === null ? '' : lineTotal(qty, item.price),
          money(item.cost),
          termCell(item, 'warrantyMonths'),
        ])
      }
    }
    for (const rawAddOn of list(data.addOns)) {
      const addOn = record(rawAddOn)
      if (!addOn) continue
      const qty = typeof addOn.qty === 'number' && Number.isFinite(addOn.qty) ? addOn.qty : 1
      out.push([
        row.id, quoteNumber, '', '', '',
        'add_on',
        text(addOn.id),
        text(addOn.name),
        text(addOn.description),
        numText(qty),
        money(addOn.price),
        lineTotal(qty, addOn.price),
        money(addOn.cost),
        termCell(addOn, 'warrantyMonths'),
      ])
    }
  }
  return out
}

function jobRows(rows: SyncRow[]): string[][] {
  return rows.map((row) => {
    const data = record(row.data) ?? {}
    const customer = customerOf(data)
    const items = list(data.items)
    return [
      row.id,
      text(row.status) || text(data.status),
      pickDate(data, 'createdAt', row.created_at),
      pickDate(data, 'updatedAt', row.updated_at),
      pickDate(data, 'scheduledDate', row.scheduled_date),
      text(data.arrivalWindow),
      text(data.customerId),
      customer.name,
      customer.phone,
      customer.email,
      text(data.serviceAddress) || customer.address,
      text(data.description),
      text(data.notes),
      text(data.quoteId),
      text(data.invoiceId),
      text(data.assigneeName),
      pickDate(data, 'completedAt', null),
      String(items.length),
      itemsTotal(items),
      itemSummary(items),
    ]
  })
}

function invoiceRows(rows: SyncRow[]): string[][] {
  return rows.map((row) => {
    const data = record(row.data) ?? {}
    const customer = customerOf(data)
    const payments = invoicePayments(data)
    const paid = paidTotal(payments)
    const total = typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : null
    const deposit = record(data.deposit)
    const items = list(data.items)
    return [
      row.id,
      numText(row.number ?? data.number),
      text(row.status) || text(data.status),
      pickDate(data, 'createdAt', row.created_at),
      pickDate(data, 'updatedAt', row.updated_at),
      text(data.jobId),
      text(data.quoteId),
      text(data.customerId),
      customer.name,
      customer.phone,
      customer.email,
      text(data.serviceAddress),
      text(data.description),
      total === null ? '' : money(total),
      payments.length ? money(paid) : '',
      total === null || !payments.length ? '' : money(total - paid),
      deposit ? money(deposit.amount) : '',
      String(items.length),
      itemSummary(items),
    ]
  })
}

function paymentRows(rows: SyncRow[]): string[][] {
  const out: string[][] = []
  for (const row of rows) {
    const data = record(row.data) ?? {}
    const customer = customerOf(data)
    const number = numText(row.number ?? data.number)
    for (const payment of invoicePayments(data)) {
      const stripe = record(payment.stripe)
      out.push([
        row.id,
        number,
        customer.name,
        text(payment.id),
        text(payment.method),
        money(payment.amount),
        isoDate(payment.at),
        text(payment.by),
        stripe ? text(stripe.sessionId) : '',
      ])
    }
  }
  return out
}

function warrantyRows(rows: SyncRow[]): string[][] {
  const out: string[][] = []
  for (const row of rows) {
    const data = record(row.data) ?? {}
    const customer = customerOf(data)
    const head = [
      row.id,
      text(data.source),
      text(data.customerId),
      customer.name,
      customer.phone,
      customer.email,
      text(data.serviceAddress),
      text(data.jobId),
      text(data.quoteId),
      pickDate(data, 'startDate', null),
      text(data.optionName),
      pickDate(data, 'voidedAt', null),
    ]
    const tail = [pickDate(data, 'createdAt', row.created_at), pickDate(data, 'updatedAt', row.updated_at)]
    const components = list(data.components).map(record).filter((item): item is Record<string, unknown> => !!item)
    const claims = list(data.claims).map(record).filter((item): item is Record<string, unknown> => !!item)
    // row_kind through claim_resolution: 11 columns.
    const middle = (cells: string[]) => Array.from({ length: 11 }, (_, i) => cells[i] ?? '')
    if (components.length === 0 && claims.length === 0) {
      out.push([...head, ...middle(['warranty']), ...tail])
      continue
    }
    for (const component of components) {
      const term = component.lifetime === true && (component.termMonths === null || component.termMonths === undefined)
        ? 'lifetime'
        : termCell(component, 'termMonths')
      out.push([...head, ...middle([
        'component',
        text(component.key),
        text(component.category),
        text(component.label),
        term,
        pickDate(component, 'expiresAt', null),
        text(component.coverage),
      ]), ...tail])
    }
    for (const claim of claims) {
      const keys = list(claim.componentKeys).filter((key): key is string => typeof key === 'string').join('; ')
      out.push([...head, ...middle([
        'claim',
        keys, '', '', '', '', '',
        text(claim.id),
        isoDate(claim.at),
        text(claim.note),
        text(claim.resolution),
      ]), ...tail])
    }
  }
  return out
}

const CUSTOMER_HEADERS = ['id', 'name', 'phone', 'email', 'address', 'notes', 'created_at', 'updated_at']
const CATALOG_HEADERS = ['id', 'category', 'name', 'customer_name', 'description', 'sku', 'unit', 'price', 'cost', 'variant_id', 'variant_name', 'warranty', 'warranty_months', 'created_at', 'updated_at']
const QUOTE_HEADERS = ['id', 'number', 'status', 'title', 'created_at', 'updated_at', 'customer_id', 'customer_name', 'customer_phone', 'customer_email', 'customer_address', 'note', 'show_line_items', 'approved_option_id', 'approved_total', 'approved_at', 'signed_name', 'declined_at']
const QUOTE_LINE_HEADERS = ['quote_id', 'quote_number', 'option_id', 'tier', 'option_name', 'line_kind', 'line_id', 'name', 'description', 'qty', 'unit_price', 'line_total', 'unit_cost', 'warranty_months']
const JOB_HEADERS = ['id', 'status', 'created_at', 'updated_at', 'scheduled_date', 'arrival_window', 'customer_id', 'customer_name', 'customer_phone', 'customer_email', 'service_address', 'description', 'notes', 'quote_id', 'invoice_id', 'assignee_name', 'completed_at', 'item_count', 'items_total', 'items']
const INVOICE_HEADERS = ['id', 'number', 'status', 'created_at', 'updated_at', 'job_id', 'quote_id', 'customer_id', 'customer_name', 'customer_phone', 'customer_email', 'service_address', 'description', 'total', 'paid_total', 'balance', 'deposit_amount', 'item_count', 'items']
const PAYMENT_HEADERS = ['invoice_id', 'invoice_number', 'customer_name', 'payment_id', 'method', 'amount', 'paid_at', 'recorded_by', 'stripe_session_id']
const WARRANTY_HEADERS = ['id', 'source', 'customer_id', 'customer_name', 'customer_phone', 'customer_email', 'service_address', 'job_id', 'quote_id', 'start_date', 'option_name', 'voided_at', 'row_kind', 'component_key', 'component_category', 'component_label', 'term_months', 'expires_at', 'coverage', 'claim_id', 'claim_at', 'claim_note', 'claim_resolution', 'created_at', 'updated_at']

/** CSV files for one company. Rows from any other company are omitted. */
export function companyExportFiles(bundle: ExportBundle): Record<string, string> {
  const orgId = bundle.orgId
  const customers = keptRows(bundle.customers, orgId)
  const catalog = keptRows(bundle.catalog, orgId)
  const quotes = keptRows(bundle.quotes, orgId)
  const jobs = keptRows(bundle.jobs, orgId)
  const invoices = keptRows(bundle.invoices, orgId)
  const warranties = keptRows(bundle.warranties, orgId)
  return {
    'customers.csv': csvDocument(CUSTOMER_HEADERS, customerRows(customers)),
    'pricebook.csv': csvDocument(CATALOG_HEADERS, catalogRows(catalog)),
    'quotes.csv': csvDocument(QUOTE_HEADERS, quoteRows(quotes)),
    'quote_lines.csv': csvDocument(QUOTE_LINE_HEADERS, quoteLineRows(quotes)),
    'jobs.csv': csvDocument(JOB_HEADERS, jobRows(jobs)),
    'invoices.csv': csvDocument(INVOICE_HEADERS, invoiceRows(invoices)),
    'payments.csv': csvDocument(PAYMENT_HEADERS, paymentRows(invoices)),
    'warranties.csv': csvDocument(WARRANTY_HEADERS, warrantyRows(warranties)),
  }
}

export async function runExport(db: ExportDb, userId: string, preferredOrgId?: string): Promise<Uint8Array> {
  const { orgId, role } = await companyForUser(db, userId, preferredOrgId)
  if (role !== 'owner' && role !== 'admin') {
    throw new ExportError(403, 'Only owners and admins can export company data')
  }
  const bundle = await loadExportBundle(db, orgId)
  return zipStored(companyExportFiles(bundle))
}
