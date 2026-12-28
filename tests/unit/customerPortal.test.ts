import { createError, type H3Event } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'
import { mintPortalLink, portalTokenHash, resetPortalLookups, type PortalLinkRow } from '../../server/utils/customerPortal'

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CUST_A = 'cust-a'
const CUST_B = 'cust-b'
const CUST_C = 'cust-c'
const SECRET = 'test-portal-secret'

const sendEmail = vi.hoisted(() => vi.fn(async () => ({ id: 'email-1', delivery: 'sent' as const })))
vi.mock('../../server/utils/email', async () => {
  const actual = await vi.importActual<typeof import('../../server/utils/email')>('../../server/utils/email')
  return { ...actual, sendEmail }
})

const { getUser, from } = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser }, from }),
}))

let role: 'owner' | 'admin' | 'tech'
let memberOrg: string
let orgAFinancing: Record<string, unknown> = {}
const portalRows = new Map<string, PortalLinkRow>()
const reads: Array<{ table: string, filters: Record<string, unknown> }> = []

const quoteA = {
  id: 'q-a', number: 10,
  data: {
    customerId: CUST_A, status: 'sent', title: 'Spring replacement', createdAt: '2026-06-01T00:00:00.000Z',
    note: 'GATE-CODE-9988', techPay: 400.25, margin: 41,
    options: [
      { name: 'Better', items: [{ name: 'Torsion set', qty: 1, price: 1200, cost: 703.62, supplier: 'Acme Wholesale' }] },
      { name: 'Best', items: [{ name: 'Torsion set', qty: 1, price: 1800, cost: 900 }] },
    ],
  },
}
const quoteDraft = {
  id: 'q-draft', number: 9,
  data: { customerId: CUST_A, status: 'draft', title: 'Hidden draft', createdAt: '2026-05-01T00:00:00.000Z', options: [{ items: [{ qty: 1, price: 10 }] }] },
}
const quoteBlake = {
  id: 'q-b', number: 11,
  data: { customerId: CUST_B, status: 'approved', title: 'Blake Other door', createdAt: '2026-06-02T00:00:00.000Z', approval: { total: 99999 }, options: [] },
}
const quoteCasey = {
  id: 'q-c', number: 12,
  data: { customerId: CUST_C, status: 'sent', title: 'Casey Elsewhere door', createdAt: '2026-06-03T00:00:00.000Z', options: [{ items: [{ qty: 1, price: 50, supplier: 'Other Supply Co' }] }] },
}
const quoteLeak = {
  id: 'q-leak', number: 13,
  data: { customerId: CUST_A, status: 'sent', title: 'Pat Homeowner leak', createdAt: '2026-06-04T00:00:00.000Z', options: [{ items: [{ qty: 1, price: 1200 }] }] },
}

function customer(id: string, name: string, email: string) {
  return { id, deleted: false, data: { name, email, notes: 'GATE-CODE-9988', supplier: 'Acme Wholesale' } }
}

function answer(table: string, filters: Record<string, unknown>) {
  if (table === 'members') {
    if (filters.org_id !== memberOrg) return { data: null, error: null }
    return { data: { role, active: true }, error: null }
  }
  if (table === 'customer_portal_links') {
    if (typeof filters.token_hash === 'string') {
      const row = [...portalRows.values()].find((item) => item.token_hash === filters.token_hash) ?? null
      return { data: row, error: null }
    }
    return { data: portalRows.get(`${filters.org_id}|${filters.customer_id}`) ?? null, error: null }
  }
  if (table === 'customers') {
    if (filters.org_id === ORG_A && filters.id === CUST_A) return { data: customer(CUST_A, 'Pat Homeowner', 'pat@example.com'), error: null }
    if (filters.org_id === ORG_B && filters.id === CUST_C) return { data: customer(CUST_C, 'Casey Elsewhere', 'casey@example.com'), error: null }
    return { data: null, error: null }
  }
  if (table === 'organizations') {
    if (filters.id === ORG_A) {
      return { data: { name: 'Northwind', qa_sandbox: true, settings: { businessName: 'Northwind Doors', phone: '469-555-0100', email: 'office@northwind.test', website: 'https://northwind.test', brand: 'teal', supplier: 'Acme Wholesale', ...orgAFinancing } }, error: null }
    }
    if (filters.id === ORG_B) {
      return { data: { name: 'Elsewhere Co', qa_sandbox: true, settings: { businessName: 'Elsewhere Co', phone: '555-0101', brand: 'navy' } }, error: null }
    }
    return { data: null, error: null }
  }
  if (table === 'quotes') return { data: quoteRows(filters), error: null }
  if (table === 'jobs') return { data: jobRows(filters), error: null }
  if (table === 'invoices') return { data: invoiceRows(filters), error: null }
  if (table === 'warranties') return { data: warrantyRows(filters), error: null }
  if (table === 'quote_links') return { data: quoteLinkRows(filters), error: null }
  if (table === 'invoice_links') return { data: invoiceLinkRows(filters), error: null }
  return { data: [], error: null }
}

function scoped(filters: Record<string, unknown>, org: string, customer: string) {
  return filters.deleted === false && filters.org_id === org && filters['data->>customerId'] === customer
}

function quoteRows(filters: Record<string, unknown>) {
  if (scoped(filters, ORG_A, CUST_A)) return [quoteA, quoteDraft, quoteBlake]
  if (scoped(filters, ORG_B, CUST_C)) return [quoteCasey, quoteLeak]
  return [{ id: 'q-x', number: 99, data: { customerId: filters['data->>customerId'], status: 'sent', title: 'UNFILTERED', createdAt: '2026-01-01T00:00:00.000Z', options: [{ items: [{ name: 'Torsion set', qty: 1, price: 703.62, cost: 703.62, supplier: 'Acme Wholesale' }] }] } }]
}

function jobRows(filters: Record<string, unknown>) {
  if (scoped(filters, ORG_A, CUST_A)) {
    return [
      { id: 'job-a', data: { customerId: CUST_A } },
      { id: 'job-b', data: { customerId: CUST_B, techPay: 400.25 } },
    ]
  }
  if (scoped(filters, ORG_B, CUST_C)) return [{ id: 'job-c', data: { customerId: CUST_C } }]
  return [{ id: 'job-x', data: { customerId: filters['data->>customerId'], techPay: 400.25 } }]
}

function invoiceRows(filters: Record<string, unknown>) {
  const unfiltered = [{
    id: 'inv-x', number: 1,
    data: { customerId: filters['data->>customerId'] || CUST_A, status: 'unpaid', total: 703.62, createdAt: '2026-01-01T00:00:00.000Z', items: [{ name: 'Tune-up', qty: 1, price: 703.62, cost: 703.62, supplier: 'Acme Wholesale' }] },
  }]
  if (filters['data->>customerId']) {
    if (scoped(filters, ORG_A, CUST_A)) {
      return [
        { id: 'inv-a', number: 50, data: { customerId: CUST_A, status: 'unpaid', total: 80, createdAt: '2026-06-01T00:00:00.000Z', items: [{ name: 'Tune-up', qty: 1, price: 80, cost: 17.5, supplier: 'Acme Wholesale' }] } },
        { id: 'inv-paid', number: 53, data: { customerId: CUST_A, status: 'partial', total: 40, createdAt: '2026-05-01T00:00:00.000Z', payments: [{ id: 'p40', amount: 40, at: '2026-05-02T00:00:00.000Z', method: 'card' }], items: [{ name: 'Tune-up', price: 40, qty: 1, cost: 9 }] } },
        { id: 'inv-b', number: 51, data: { customerId: CUST_B, status: 'unpaid', total: 55555, createdAt: '2026-06-02T00:00:00.000Z', items: [{ name: 'Tune-up', price: 55555, qty: 1 }] } },
      ]
    }
    if (scoped(filters, ORG_B, CUST_C)) {
      return [{ id: 'inv-c', number: 60, data: { customerId: CUST_C, status: 'unpaid', total: 25, createdAt: '2026-06-03T00:00:00.000Z', items: [] } }]
    }
    return unfiltered
  }
  const ids = Array.isArray(filters.job_id) ? filters.job_id : []
  if (filters.deleted !== false || (filters.org_id !== ORG_A && filters.org_id !== ORG_B)) return unfiltered
  const rows = []
  if (ids.includes('job-a') && filters.org_id === ORG_A) {
    rows.push({ id: 'inv-job', number: 52, data: { jobId: 'job-a', status: 'unpaid', total: 15, createdAt: '2026-07-01T00:00:00.000Z', items: [{ name: 'Haul away', qty: 1, price: 15, cost: 4, supplier: 'Acme Wholesale' }] } })
  }
  if (ids.includes('job-b')) {
    rows.push({ id: 'inv-b', number: 51, data: { customerId: CUST_B, jobId: 'job-b', status: 'unpaid', total: 55555, createdAt: '2026-06-02T00:00:00.000Z', items: [] } })
  }
  if (ids.includes('job-x')) return unfiltered
  return rows
}

function warrantyRows(filters: Record<string, unknown>) {
  const covered = {
    key: 'springs', category: 'springs', label: 'Springs', termMonths: 60, lifetime: false,
    expiresAt: '2031-06-01', coverage: 'covered', notes: 'internal note', cost: 703.62, supplier: 'Acme Wholesale',
  }
  if (filters.deleted === false && filters.org_id === ORG_A && filters.customer_id === CUST_A) {
    return [
      { customer_id: CUST_A, data: { customerId: CUST_A, optionName: 'Spring warranty', startDate: '2026-06-01', notes: 'GATE-CODE-9988', supplier: 'Acme Wholesale', components: [covered], claims: [{ note: 'secret claim' }] } },
      { customer_id: CUST_B, data: { customerId: CUST_B, optionName: 'Blake Other warranty', startDate: '2026-01-01', components: [] } },
    ]
  }
  if (filters.deleted === false && filters.org_id === ORG_B && filters.customer_id === CUST_C) {
    return [{ customer_id: CUST_C, data: { customerId: CUST_C, optionName: 'Elsewhere warranty', startDate: '2026-04-01', components: [] } }]
  }
  return [{ customer_id: filters.customer_id, data: { customerId: filters.customer_id, optionName: 'UNFILTERED', startDate: '2026-01-01', notes: 'GATE-CODE-9988', components: [] } }]
}

function quoteLinkRows(filters: Record<string, unknown>) {
  const ids = Array.isArray(filters.quote_id) ? filters.quote_id as string[] : []
  if (filters.org_id !== ORG_A && filters.org_id !== ORG_B) return []
  const rows = []
  if (ids.includes('q-a')) rows.push({ token: 'quotetoken123456789', revoked: false, quote_id: 'q-a', org_id: ORG_A, snapshot: { supplier: 'Acme Wholesale', cost: 703.62 } })
  if (ids.includes('q-b')) rows.push({ token: 'otherquotetoken12345', revoked: false, quote_id: 'q-b', org_id: ORG_A, snapshot: { supplier: 'Acme Wholesale' } })
  if (ids.includes('q-c')) rows.push({ token: 'caseyquotetoken12345', revoked: false, quote_id: 'q-c', org_id: ORG_B })
  return rows
}

function invoiceLinkRows(filters: Record<string, unknown>) {
  const ids = Array.isArray(filters.invoice_id) ? filters.invoice_id as string[] : []
  if (filters.org_id !== ORG_A && filters.org_id !== ORG_B) return []
  const rows = []
  if (ids.includes('inv-a')) rows.push({ token: 'paytoken1234567890', revoked: false, invoice_id: 'inv-a', org_id: ORG_A, supplier: 'Acme Wholesale' })
  if (ids.includes('inv-paid')) rows.push({ token: 'revokedtoken12345678', revoked: true, invoice_id: 'inv-paid', org_id: ORG_A })
  if (ids.includes('inv-b')) rows.push({ token: 'othertoken1234567890', revoked: false, invoice_id: 'inv-b', org_id: ORG_A })
  if (ids.includes('inv-job')) rows.push({ token: 'jobtoken12345678901', revoked: false, invoice_id: 'inv-job', org_id: ORG_A })
  if (ids.includes('inv-c')) rows.push({ token: 'caseytoken123456789', revoked: false, invoice_id: 'inv-c', org_id: ORG_B })
  return rows
}

function applyWrite(table: string, payload: Record<string, unknown> | null, filters: Record<string, unknown>) {
  if (table !== 'customer_portal_links' || !payload) return
  const org = String(payload.org_id || filters.org_id || '')
  const customer = String(payload.customer_id || filters.customer_id || '')
  const prev = portalRows.get(`${org}|${customer}`)
  portalRows.set(`${org}|${customer}`, {
    org_id: org,
    customer_id: customer,
    token_hash: String(payload.token_hash ?? prev?.token_hash ?? ''),
    nonce: String(payload.nonce ?? prev?.nonce ?? ''),
    expires_at: String(payload.expires_at ?? prev?.expires_at ?? ''),
    revoked_at: payload.revoked_at === undefined ? (prev?.revoked_at ?? null) : (payload.revoked_at as string | null),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  resetPortalLookups()
  role = 'owner'
  memberOrg = ORG_A
  portalRows.clear()
  orgAFinancing = {}
  reads.length = 0
  sendEmail.mockResolvedValue({ id: 'email-1', delivery: 'sent' })
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
  from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {}
    let op: 'select' | 'write' = 'select'
    let payload: Record<string, unknown> | null = null
    const finish = () => {
      if (op === 'write') {
        applyWrite(table, payload, filters)
        return Promise.resolve({ data: null, error: null })
      }
      reads.push({ table, filters: { ...filters } })
      return Promise.resolve(answer(table, filters))
    }
    const builder = {
      select: () => builder,
      insert: (row: Record<string, unknown>) => { op = 'write'; payload = row; return builder },
      update: (row: Record<string, unknown>) => { op = 'write'; payload = row; return builder },
      eq: (key: string, value: unknown) => { filters[key] = value; return builder },
      in: (key: string, value: unknown) => { filters[key] = value; return builder },
      order: () => builder,
      limit: () => builder,
      maybeSingle: () => finish(),
      single: () => finish(),
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => finish().then(resolve, reject),
    }
    return builder
  })
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('setHeader', () => {})
  vi.stubGlobal('getHeader', (_event: unknown, name: string) => {
    if (name === 'authorization') return 'Bearer test-token'
    if (name === 'x-forwarded-for') return '203.0.113.9'
    return ''
  })
  vi.stubGlobal('getRouterParam', (event: { context?: { params?: Record<string, string> } }, name: string) => event.context?.params?.[name] ?? '')
  vi.stubGlobal('readBody', async (event: { body?: unknown }) => event.body)
  vi.stubGlobal('getRequestURL', () => new URL('https://dev.squatchflow.com/api/customers/portal'))
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { supabase: { url: 'https://example.test' } }, supabase: { secretKey: SECRET } }))
})

function seed(org: string, customer: string, patch: Partial<PortalLinkRow> = {}) {
  const minted = mintPortalLink(org, customer, SECRET)
  const row: PortalLinkRow = {
    org_id: org,
    customer_id: customer,
    token_hash: minted.tokenHash,
    nonce: minted.nonce,
    expires_at: minted.expiresAt,
    revoked_at: null,
    ...patch,
  }
  portalRows.set(`${org}|${customer}`, row)
  return { minted, row }
}

async function publicHandler() {
  const mod = await import('../../server/api/public/c/[token].get')
  return mod.default as unknown as (event: H3Event) => Promise<Record<string, unknown>>
}
async function teamHandler() {
  const mod = await import('../../server/api/customers/portal.post')
  return mod.default as unknown as (event: H3Event) => Promise<Record<string, unknown>>
}
function publicEvent(token: string) {
  return { context: { params: { token } }, node: { req: { socket: {} } } } as unknown as H3Event
}
function teamEvent(body: Record<string, unknown>) {
  return { body, node: { req: { socket: {} } } } as unknown as H3Event
}

function keysOf(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysOf(item, found))
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      found.add(key.toLowerCase())
      keysOf(item, found)
    }
  }
  return found
}

it('shows only customer A in company A, with no costs or supplier fields', async () => {
  const live = seed(ORG_A, CUST_A)
  seed(ORG_B, CUST_C)
  const run = await publicHandler()
  const body = await run(publicEvent(live.minted.token))
  const json = JSON.stringify(body)
  expect(body.customerName).toBe('Pat Homeowner')
  expect(json).toContain('Northwind Doors')
  expect(json).toContain('Spring replacement')
  expect(json).toContain('Spring warranty')
  expect(json).toContain('Springs')
  expect(json).toContain('/s/quotetoken123456789')
  expect(json).toContain('/pay/paytoken1234567890')
  expect(json).not.toContain('Blake Other')
  expect(json).not.toContain('Casey Elsewhere')
  expect(json).not.toContain('Pat Homeowner leak')
  expect(json).not.toContain('Hidden draft')
  expect(json).not.toContain('UNFILTERED')
  expect(json).not.toContain('Acme Wholesale')
  expect(json).not.toContain('Other Supply Co')
  expect(json).not.toContain('703.62')
  expect(json).not.toContain('400.25')
  expect(json).not.toContain('55555')
  expect(json).not.toContain('GATE-CODE-9988')
  expect(json).not.toContain('secret claim')
  expect(json).not.toContain('Torsion set')
  expect(json).not.toContain('Tune-up')
  expect(json).not.toContain('Haul away')
  expect(json).not.toContain('pat@example.com')
  expect(json).not.toContain('othertoken')
  expect(json).not.toContain('otherquotetoken')
  const keys = keysOf(body)
  for (const key of ['cost', 'supplier', 'vendor', 'notes', 'note', 'margin', 'techpay', 'claims', 'catalogid', 'signature']) {
    expect(keys.has(key)).toBe(false)
  }
  const quotes = body.quotes as Array<{ total: number, totalHigh: number | null, viewPath: string | null }>
  expect(quotes).toEqual([expect.objectContaining({ total: 1200, totalHigh: 1800, viewPath: '/s/quotetoken123456789' })])
  const invoices = body.invoices as Array<{ amount: number, amount_paid: number, balance_due: number, status: string, payPath: string | null }>
  expect(invoices.map((inv) => inv.amount).sort((a, b) => a - b)).toEqual([15, 40, 80])
  expect(invoices.find((inv) => inv.amount === 80)).toMatchObject({ status: 'unpaid', amount_paid: 0, balance_due: 80 })
  expect(invoices.find((inv) => inv.amount === 40)).toMatchObject({ status: 'paid', amount_paid: 40, balance_due: 0, payPath: null })
  const orgs = reads.map((read) => read.filters.org_id ?? read.filters.id).filter((id) => id === ORG_A || id === ORG_B)
  expect(orgs).toContain(ORG_A)
  expect(orgs).not.toContain(ORG_B)
})

it('does not let customer A’s token read company B', async () => {
  const a = seed(ORG_A, CUST_A)
  const b = seed(ORG_B, CUST_C)
  const run = await publicHandler()
  const own = await run(publicEvent(a.minted.token))
  const other = await run(publicEvent(b.minted.token))
  expect(JSON.stringify(own)).toContain('Pat Homeowner')
  expect(JSON.stringify(own)).not.toContain('Casey Elsewhere')
  expect(JSON.stringify(other)).toContain('Casey Elsewhere')
  expect(JSON.stringify(other)).not.toContain('Pat Homeowner')
  expect(JSON.stringify(other)).not.toContain('Spring replacement')
  expect(JSON.stringify(other)).not.toContain('Acme Wholesale')
})

it('returns the same 404 for a bad, expired, revoked, or rebound token and does not read quotes', async () => {
  const run = await publicHandler()
  await expect(run(publicEvent('not-a-token'))).rejects.toMatchObject({ statusCode: 404, statusMessage: 'Not found' })
  expect(reads.map((read) => read.table)).toEqual(['customer_portal_links'])

  reads.length = 0
  const expired = mintPortalLink(ORG_A, CUST_A, SECRET, new Date('2020-01-01T00:00:00.000Z'))
  portalRows.set(`${ORG_A}|${CUST_A}`, {
    org_id: ORG_A, customer_id: CUST_A, token_hash: expired.tokenHash, nonce: expired.nonce,
    expires_at: expired.expiresAt, revoked_at: null,
  })
  await expect(run(publicEvent(expired.token))).rejects.toMatchObject({ statusCode: 404, statusMessage: 'Not found' })

  reads.length = 0
  const live = seed(ORG_A, CUST_A)
  portalRows.set(`${ORG_A}|${CUST_A}`, { ...live.row, revoked_at: new Date().toISOString() })
  await expect(run(publicEvent(live.minted.token))).rejects.toMatchObject({ statusCode: 404, statusMessage: 'Not found' })

  reads.length = 0
  const rebound = seed(ORG_A, CUST_A)
  portalRows.set(`${ORG_A}|${CUST_A}`, { ...rebound.row, customer_id: CUST_B })
  await expect(run(publicEvent(rebound.minted.token))).rejects.toMatchObject({ statusCode: 404, statusMessage: 'Not found' })
  expect(reads.every((read) => read.table === 'customer_portal_links')).toBe(true)
})

it('lets a tech copy an existing link and blocks minting, revoke, and another company', async () => {
  const run = await teamHandler()
  role = 'tech'
  await expect(run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'link' }))).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'Only an owner or admin can create this link',
  })
  expect(portalRows.size).toBe(0)

  const seeded = seed(ORG_A, CUST_A)
  const copied = await run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'link' }))
  const token = decodeURIComponent(String(copied.url).split('/c/')[1] || '')
  expect(token).toBe(seeded.minted.token)
  expect(portalRows.get(`${ORG_A}|${CUST_A}`)?.token_hash).toBe(seeded.row.token_hash)

  await expect(run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'revoke' }))).rejects.toMatchObject({ statusCode: 403 })
  await expect(run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'regenerate' }))).rejects.toMatchObject({ statusCode: 403 })
  expect(portalRows.get(`${ORG_A}|${CUST_A}`)?.token_hash).toBe(seeded.row.token_hash)

  reads.length = 0
  await expect(run(teamEvent({ orgId: ORG_B, customerId: CUST_C, action: 'link' }))).rejects.toMatchObject({ statusCode: 403 })
  expect(reads.map((read) => read.table)).toEqual(['members'])
})

it('lets an owner revoke and replace the link, and emails only this customer', async () => {
  const run = await teamHandler()
  const first = await run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'link' }))
  const firstToken = decodeURIComponent(String(first.url).split('/c/')[1] || '')
  const replaced = await run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'regenerate' }))
  const nextToken = decodeURIComponent(String(replaced.url).split('/c/')[1] || '')
  expect(nextToken).not.toBe(firstToken)
  expect(portalRows.get(`${ORG_A}|${CUST_A}`)?.token_hash).toBe(portalTokenHash(nextToken))
  expect(portalRows.get(`${ORG_A}|${CUST_A}`)?.token_hash).not.toBe(portalTokenHash(firstToken))

  const sent = await run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'send' }))
  expect(sent.sent).toBe(true)
  expect(sent.to).toBe('pat@example.com')
  const mailed = sendEmail.mock.calls.at(-1)?.[0] as { to: string, text: string, html: string }
  expect(mailed.to).toBe('pat@example.com')
  expect(mailed.text).not.toContain('Acme Wholesale')
  expect(mailed.text).not.toContain('703.62')
  expect(mailed.html).not.toContain('Acme Wholesale')

  const revoked = await run(teamEvent({ orgId: ORG_A, customerId: CUST_A, action: 'revoke' }))
  expect(revoked).toEqual({ revoked: true })
  expect(portalRows.get(`${ORG_A}|${CUST_A}`)?.revoked_at).toBeTruthy()
})

it('returns a sanitized https financing apply URL only when financing is on', async () => {
  const live = seed(ORG_A, CUST_A)
  const run = await publicHandler()

  orgAFinancing = { showFinancing: true, financingApplicationUrl: '  https://apply.example.com/prequal  ' }
  const allowed = await run(publicEvent(live.minted.token))
  expect(allowed.financingApplyUrl).toBe('https://apply.example.com/prequal')
  expect(JSON.stringify(allowed)).not.toMatch(/Wisetack|Hearth|Synchrony/)

  orgAFinancing = { showFinancing: true, financingApplicationUrl: 'http://apply.example.com/prequal' }
  expect((await run(publicEvent(live.minted.token))).financingApplyUrl).toBe('')

  orgAFinancing = { showFinancing: true, financingApplicationUrl: 'javascript:alert(1)' }
  expect((await run(publicEvent(live.minted.token))).financingApplyUrl).toBe('')

  orgAFinancing = { showFinancing: false, financingApplicationUrl: 'https://apply.example.com/prequal' }
  expect((await run(publicEvent(live.minted.token))).financingApplyUrl).toBe('')
})
