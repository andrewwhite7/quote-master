import { lineNet } from '../../shared/utils/linePricing'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { balanceOf, paidTotal, statusOf } from '../../app/utils/payments'
import { WARRANTY_STATUS } from '../../app/utils/status'
import type { Invoice, WarrantyComponent, WarrantyRecord } from '../../app/utils/types'
import { componentStatus, recordStatus } from '../../app/utils/warranty'
import { sha256 } from './links'
import { financingApplyHref } from '../../app/utils/financing'
import { orgLook, type OrgSettings } from './quotes'
import { isUuid } from './team'

/** How long a portal link works. Regenerating starts a new window. */
export const PORTAL_TTL_MS = 90 * 24 * 60 * 60 * 1000
/** Refuse enormous tokens before hashing them into a lookup. */
export const PORTAL_TOKEN_MAX = 512
const CUSTOMER_ID = /^[A-Za-z0-9_-]{1,128}$/
const PUBLIC_TOKEN = /^[A-Za-z0-9_-]{16,40}$/
const LOOKUP_WINDOW_MS = 60_000
const LOOKUP_LIMIT = 40

const hits = new Map<string, number[]>()

/**
 * Per-IP cap on public portal lookups. In-memory, so it limits one server
 * instance; the token check below does not depend on it.
 */
export function allowPortalLookup(key: string, now = Date.now()): boolean {
  if (hits.size > 5000) hits.clear()
  const prev = (hits.get(key) ?? []).filter((t) => now - t < LOOKUP_WINDOW_MS)
  if (prev.length >= LOOKUP_LIMIT) {
    hits.set(key, prev)
    return false
  }
  prev.push(now)
  hits.set(key, prev)
  return true
}

export function resetPortalLookups() {
  hits.clear()
}

export interface PortalClaims {
  v: 1
  /** Company id (organizations.id). */
  o: string
  /** Saved customer id. */
  c: string
  /** Expiry, unix seconds. */
  e: number
  /** 32 random bytes, base64url. Stored on the row; not the link by itself. */
  n: string
}

export interface PortalLinkRow {
  org_id: string
  customer_id: string
  token_hash: string
  nonce: string
  expires_at: string
  revoked_at: string | null
}

export const isCustomerId = (s: unknown): s is string => typeof s === 'string' && CUSTOMER_ID.test(s)

/** Purpose-specific key from the server secret. The secret is not the token. */
function macKey(secret: string): Buffer {
  return createHmac('sha256', 'squatchflow-customer-portal-v1').update(secret).digest()
}

export function portalSecret(): string {
  const cfg = useRuntimeConfig()
  const secret = (cfg.supabase as { secretKey?: string, serviceKey?: string }).secretKey
    || (cfg.supabase as { serviceKey?: string }).serviceKey
    || ''
  if (!secret) throw createError({ statusCode: 500, statusMessage: 'Server is missing Supabase settings' })
  return secret
}

export function signPortalToken(claims: PortalClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const sig = createHmac('sha256', macKey(secret)).update(payload).digest('base64url')
  return `${payload}~${sig}`
}

export function portalTokenHash(token: string): string {
  return sha256(boundPortalToken(token))
}

export function boundPortalToken(token: string): string {
  return token.length > PORTAL_TOKEN_MAX ? token.slice(0, PORTAL_TOKEN_MAX) : token
}

/** Signature and shape only. Expiry and revocation are portalAccessOk. */
export function verifyPortalToken(token: string, secret: string): PortalClaims | null {
  const presented = boundPortalToken(token)
  const cut = presented.lastIndexOf('~')
  const payload = cut > 0 ? presented.slice(0, cut) : ''
  const sigPart = cut > 0 ? presented.slice(cut + 1) : ''
  const expected = createHmac('sha256', macKey(secret)).update(payload || '~').digest()
  const given = sigPart ? Buffer.from(sigPart, 'base64url') : Buffer.alloc(0)
  const sameLen = given.length === expected.length && given.length > 0
  const macOk = timingSafeEqual(sameLen ? given : Buffer.alloc(expected.length), expected) && sameLen
  if (!macOk || !payload) return null
  let parsed: Partial<PortalClaims> | null = null
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<PortalClaims>
  } catch {
    return null
  }
  const orgId = parsed?.o
  const customerId = parsed?.c
  const exp = parsed?.e
  const nonce = parsed?.n
  if (!parsed || parsed.v !== 1 || !isUuid(orgId) || !isCustomerId(customerId)) return null
  if (typeof exp !== 'number' || !Number.isInteger(exp) || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) return null
  return { v: 1, o: orgId, c: customerId, e: exp, n: nonce }
}

/** Constant-time hex compare. A different length still does a compare, then fails. */
export function timingSafeHex(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b.length === a.length ? b : a)
  const same = timingSafeEqual(left, right)
  return same && b.length === a.length
}

/**
 * The token is signed, hashed to this row, bound to this company and
 * customer, unexpired, and not revoked. Any miss is a plain failure.
 */
export function portalAccessOk(token: string, row: PortalLinkRow | null, secret: string, now = new Date()): boolean {
  const presented = boundPortalToken(token)
  const claims = verifyPortalToken(presented, secret)
  const digest = portalTokenHash(presented)
  const hashOk = !!row && timingSafeHex(digest, row.token_hash)
  if (!claims || !row || !hashOk) return false
  if (row.revoked_at) return false
  const expMs = new Date(row.expires_at).getTime()
  if (!Number.isFinite(expMs) || expMs <= now.getTime()) return false
  if (claims.e !== Math.floor(expMs / 1000)) return false
  if (claims.o !== row.org_id || claims.c !== row.customer_id || claims.n !== row.nonce) return false
  return true
}

export function mintPortalLink(orgId: string, customerId: string, secret: string, now = new Date()) {
  const exp = new Date(now.getTime() + PORTAL_TTL_MS)
  const nonce = randomBytes(32).toString('base64url')
  const claims: PortalClaims = { v: 1, o: orgId, c: customerId, e: Math.floor(exp.getTime() / 1000), n: nonce }
  const token = signPortalToken(claims, secret)
  return { token, tokenHash: portalTokenHash(token), nonce, expiresAt: exp.toISOString(), claims }
}

/** Rebuild the customer URL from the stored nonce. The raw token is not in the database. */
export function tokenForRow(row: Pick<PortalLinkRow, 'org_id' | 'customer_id' | 'nonce' | 'expires_at'>, secret: string): string {
  const expMs = new Date(row.expires_at).getTime()
  const claims: PortalClaims = {
    v: 1, o: row.org_id, c: row.customer_id, e: Math.floor(expMs / 1000), n: row.nonce,
  }
  return signPortalToken(claims, secret)
}

const FORBIDDEN = new Set([
  'cost', 'costs', 'partscost', 'margin', 'grossprofit', 'supplier', 'suppliername', 'vendor', 'vendorname',
  'notes', 'note', 'internalnotes', 'techpay', 'payrate', 'addedby', 'signature',
  'useragent', 'catalogid', 'variantid', 'ip', 'voidreason', 'claims',
])

/** Drop private keys wherever they sit, including nested line items. */
export function stripPortal<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => stripPortal(item)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN.has(key.toLowerCase())) continue
      out[key] = stripPortal(item)
    }
    return out as T
  }
  return value
}

interface QuoteRow { id: string, number: number | null, data: Record<string, unknown> | null }
interface InvoiceRow { id: string, number: number | null, data: Record<string, unknown> | null }
interface LinkRow { token?: string, revoked?: boolean, quote_id?: string, invoice_id?: string, org_id?: string }

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function lineTotal(items: unknown): number {
  if (!Array.isArray(items)) return 0
  return items.reduce((sum, item) => {
    if (!item || typeof item !== 'object') return sum
    const qty = Number((item as { qty?: unknown }).qty)
    const price = Number((item as { price?: unknown }).price)
    if (!Number.isFinite(qty) || !Number.isFinite(price)) return sum
    return sum + lineNet({ qty, price, discount: item.discount })
  }, 0)
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100
}

function publicPath(prefix: '/s/' | '/pay/', token: unknown): string | null {
  return typeof token === 'string' && PUBLIC_TOKEN.test(token) ? `${prefix}${token}` : null
}

function quoteViews(rows: QuoteRow[], links: LinkRow[], orgId: string, customerId: string) {
  const viewByQuote = new Map<string, string>()
  for (const link of links) {
    if (link.org_id !== orgId || link.revoked || !link.quote_id) continue
    const path = publicPath('/s/', link.token)
    if (path) viewByQuote.set(link.quote_id, path)
  }
  const out = []
  for (const row of rows) {
    const data = row.data ?? {}
    if (data.customerId !== customerId) continue
    const status = data.status
    if (status !== 'sent' && status !== 'approved' && status !== 'declined') continue
    const number = typeof row.number === 'number' ? row.number : Number(data.number)
    if (!Number.isFinite(number)) continue
    const approval = data.approval as { total?: unknown } | null | undefined
    let total = 0
    let totalHigh: number | null = null
    if (approval && typeof approval.total === 'number' && Number.isFinite(approval.total)) {
      total = round2(approval.total)
    } else {
      const options = Array.isArray(data.options) ? data.options : []
      const totals = options.map((option) => lineTotal(option && typeof option === 'object' ? (option as { items?: unknown }).items : []))
      if (totals.length) {
        const lo = Math.min(...totals)
        const hi = Math.max(...totals)
        total = round2(lo)
        if (hi - lo > 0.009) totalHigh = round2(hi)
      }
    }
    const date = text(data.createdAt, 40)
    out.push({
      number,
      title: text(data.title, 160),
      status,
      date,
      total,
      totalHigh,
      viewPath: viewByQuote.get(row.id) ?? null,
    })
  }
  return out
}

export type PortalPayStatus = 'paid' | 'partial' | 'unpaid'

/** Paid, part-paid, and still due, from the payments already stored on the invoice. */
export function portalInvoiceFacts(data: Record<string, unknown>): { amount: number, amount_paid: number, balance_due: number, status: PortalPayStatus } {
  const total = round2(typeof data.total === 'number' ? data.total : Number(data.total) || 0)
  const inv = {
    total,
    payment: data.payment as Invoice['payment'],
    payments: Array.isArray(data.payments) ? data.payments as Invoice['payments'] : undefined,
  }
  return {
    amount: total,
    amount_paid: paidTotal(inv),
    balance_due: balanceOf(inv),
    status: statusOf(inv),
  }
}

function invoiceViews(rows: InvoiceRow[], links: LinkRow[], orgId: string, customerId: string, jobIds: Set<string>) {
  const payByInvoice = new Map<string, string>()
  for (const link of links) {
    if (link.org_id !== orgId || link.revoked || !link.invoice_id) continue
    const path = publicPath('/pay/', link.token)
    if (path) payByInvoice.set(link.invoice_id, path)
  }
  const seen = new Set<string>()
  const out = []
  for (const row of rows) {
    if (seen.has(row.id)) continue
    const data = row.data ?? {}
    const explicit = typeof data.customerId === 'string' ? data.customerId : ''
    const jobId = typeof data.jobId === 'string' ? data.jobId : ''
    if (explicit && explicit !== customerId) continue
    if (!explicit && !jobIds.has(jobId)) continue
    const number = typeof row.number === 'number' ? row.number : Number(data.number)
    if (!Number.isFinite(number)) continue
    seen.add(row.id)
    const facts = portalInvoiceFacts(data)
    out.push({
      number,
      date: text(data.createdAt, 40),
      ...facts,
      payPath: payByInvoice.get(row.id) ?? null,
    })
  }
  return out
}

function asWarrantyComponent(raw: unknown): WarrantyComponent | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Partial<WarrantyComponent>
  const label = text(source.label, 200)
  if (!label) return null
  const termMonths = source.termMonths === null || typeof source.termMonths === 'number' ? source.termMonths : null
  return {
    key: text(source.key, 80) || label,
    category: source.category ?? 'other',
    label,
    termMonths,
    lifetime: source.lifetime === true || termMonths === null,
    expiresAt: typeof source.expiresAt === 'string' ? source.expiresAt : null,
    coverage: source.coverage === 'none' || source.coverage === 'manufacturer' ? source.coverage : 'covered',
    supersededAt: typeof source.supersededAt === 'string' ? source.supersededAt : undefined,
  }
}

/** Same voided and expired roll-up as the warranty register. A voided record is Voided, including its parts. */
export function portalWarrantyFacts(data: Record<string, unknown>) {
  const componentsIn = (Array.isArray(data.components) ? data.components : [])
    .map(asWarrantyComponent)
    .filter((c): c is WarrantyComponent => !!c)
  const voidedAt = typeof data.voidedAt === 'string' && data.voidedAt ? data.voidedAt : undefined
  const record = { voidedAt, components: componentsIn, claims: [] } as unknown as WarrantyRecord
  const status = recordStatus(record)
  return {
    name: text(data.optionName, 200) || 'Warranty',
    startDate: text(data.startDate, 40),
    status: WARRANTY_STATUS[status].label,
    components: componentsIn.map((component) => {
      const key = status === 'voided' ? 'voided' as const : componentStatus(component)
      return { label: component.label, status: WARRANTY_STATUS[key].label }
    }),
  }
}

function warrantyViews(rows: Array<{ data?: Record<string, unknown> | null, customer_id?: string | null }>, customerId: string) {
  const out = []
  for (const row of rows) {
    if (row.customer_id && row.customer_id !== customerId) continue
    const data = row.data ?? {}
    if (typeof data.customerId === 'string' && data.customerId !== customerId) continue
    out.push(portalWarrantyFacts(data))
  }
  return out.sort((a, b) => b.startDate.localeCompare(a.startDate))
}

async function many<T>(query: PromiseLike<{ data: T[] | null, error: { code?: string } | null }>, label: string): Promise<T[]> {
  const { data, error } = await query
  if (error) {
    console.error('[portal]', label, error.code ?? 'error')
    throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
  }
  return Array.isArray(data) ? data : []
}

const NOT_FOUND = () => createError({ statusCode: 404, statusMessage: 'Not found' })

/**
 * Public portal read. The company and customer come from the stored row
 * the token hash points at, never from the URL. Every later read repeats
 * those two filters. A bad, expired, or revoked token is the same 404.
 */
export async function readCustomerPortal(db: SupabaseClient, token: string, secret: string, now = new Date()) {
  const presented = boundPortalToken(token)
  const digest = portalTokenHash(presented)
  const { data: link, error: linkError } = await db.from('customer_portal_links')
    .select('org_id, customer_id, token_hash, nonce, expires_at, revoked_at')
    .eq('token_hash', digest)
    .maybeSingle()
  if (linkError) {
    console.error('[portal] link', linkError.code ?? 'error')
    throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
  }
  const row = link as PortalLinkRow | null
  if (!portalAccessOk(presented, row, secret, now) || !row) throw NOT_FOUND()
  const orgId = row.org_id
  const customerId = row.customer_id
  if (!isUuid(orgId) || !isCustomerId(customerId)) throw NOT_FOUND()

  const { data: customer, error: customerError } = await db.from('customers')
    .select('id, data, deleted')
    .eq('org_id', orgId)
    .eq('id', customerId)
    .maybeSingle()
  if (customerError) {
    console.error('[portal] customer', customerError.code ?? 'error')
    throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
  }
  if (!customer || customer.deleted) throw NOT_FOUND()

  const [quotes, jobs, warranties, orgResult] = await Promise.all([
    many<QuoteRow>(db.from('quotes').select('id, number, data').eq('org_id', orgId).eq('deleted', false).eq('data->>customerId', customerId).order('created_at', { ascending: false }).limit(100), 'quotes'),
    many<{ id: string, data: Record<string, unknown> | null }>(db.from('jobs').select('id, data').eq('org_id', orgId).eq('deleted', false).eq('data->>customerId', customerId).limit(200), 'jobs'),
    many<{ data: Record<string, unknown> | null, customer_id: string | null }>(db.from('warranties').select('data, customer_id').eq('org_id', orgId).eq('deleted', false).eq('customer_id', customerId).limit(100), 'warranties'),
    db.from('organizations').select('name, settings').eq('id', orgId).maybeSingle(),
  ])
  if (orgResult.error || !orgResult.data) throw NOT_FOUND()

  const ownQuotes = quotes.filter((q) => {
    const status = q.data?.status
    return q.data?.customerId === customerId && (status === 'sent' || status === 'approved' || status === 'declined')
  })
  const jobIds = new Set<string>()
  for (const job of jobs) {
    if (job.data?.customerId === customerId) jobIds.add(job.id)
  }
  const ownInvoices = await many<InvoiceRow>(
    db.from('invoices').select('id, number, data').eq('org_id', orgId).eq('deleted', false).eq('data->>customerId', customerId).limit(100),
    'invoices',
  )
  const jobInvoices = jobIds.size
    ? await many<InvoiceRow>(
      db.from('invoices').select('id, number, data').eq('org_id', orgId).eq('deleted', false).in('job_id', [...jobIds]).limit(100),
      'invoices',
    )
    : []
  const invoices = [...ownInvoices, ...jobInvoices].filter((inv) => {
    const explicit = inv.data?.customerId
    if (typeof explicit === 'string') return explicit === customerId
    const jobId = inv.data?.jobId
    return typeof jobId === 'string' && jobIds.has(jobId)
  })
  const quoteIds = ownQuotes.map((q) => q.id).filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 80)
  const invoiceIds = invoices.map((inv) => inv.id).filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 80)
  const [quoteLinks, invoiceLinks] = await Promise.all([
    quoteIds.length
      ? many<LinkRow>(db.from('quote_links').select('token, revoked, quote_id, org_id').eq('org_id', orgId).in('quote_id', quoteIds), 'quote-links')
      : Promise.resolve([]),
    invoiceIds.length
      ? many<LinkRow>(db.from('invoice_links').select('token, revoked, invoice_id, org_id').eq('org_id', orgId).in('invoice_id', invoiceIds), 'invoice-links')
      : Promise.resolve([]),
  ])

  const settings = (orgResult.data.settings ?? {}) as OrgSettings
  const look = orgLook(orgId, settings)
  const customerData = (customer.data ?? {}) as { name?: unknown }
  const payload = {
    customerName: text(customerData.name, 120),
    business: {
      name: text(settings.businessName, 160) || text(orgResult.data.name, 160),
      phone: text(settings.phone, 40),
      email: text(settings.email, 254),
      website: text(settings.website, 200),
      brand: look.brand,
      logo: look.logo,
    },
    quotes: quoteViews(ownQuotes, quoteLinks, orgId, customerId),
    invoices: invoiceViews(invoices, invoiceLinks, orgId, customerId, jobIds),
    warranties: warrantyViews(warranties, customerId),
    // Server-side https:// check. Empty when financing is off or the saved URL is unsafe.
    financingApplyUrl: financingApplyHref(settings),
  }
  return stripPortal(payload)
}
