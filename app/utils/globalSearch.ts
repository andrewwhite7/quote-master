// Client-side global search over the signed-in company's already-loaded store
// data (#139). Pure matching, ranking and grouping so the command palette
// can stay a thin view. No network, no schema, no invented job numbers:
// jobs have no sequential number, so a job matches on its id, the linked
// quote number, customer name, description and status.
import { digits } from './customers'
import { money } from './helpers'
import { invoiceLabel, jobStatusLabel } from './jobs'
import { INVOICE_STATUS, QUOTE_STATUS } from './status'
import type { Invoice, Job, Quote, SavedCustomer } from './types'

export type SearchKind = 'action' | 'customer' | 'quote' | 'job' | 'invoice'

export interface SearchHit {
  id: string
  kind: SearchKind
  title: string
  meta: string
  to: string
  icon: string
  customerId?: string
  customerName?: string
}

export interface SearchGroup {
  id: SearchKind | 'actions'
  label: string
  hits: SearchHit[]
}

/** Stable customer identity for "New quote for …". Primitives only, so a
 *  remembered customer can be stored in a Vue ref without retriggering search. */
export interface RememberedCustomer {
  id: string
  title: string
}

export type CustomerHint = SearchHit | RememberedCustomer

export interface SearchSource {
  customers: SavedCustomer[]
  quotes: Quote[]
  jobs: Job[]
  invoices: Invoice[]
  /** Owners and admins see invoice totals. Techs never see invoices. */
  revenue: boolean
}

const LIMIT = 8

const text = (s: unknown) => (typeof s === 'string' ? s : '').trim()
const norm = (s: unknown) => text(s).toLowerCase().replace(/\s+/g, ' ')

function includes(hay: unknown, q: string) {
  const h = norm(hay)
  return !!h && !!q && h.includes(q)
}

function starts(hay: unknown, q: string) {
  const h = norm(hay)
  return !!h && !!q && h.startsWith(q)
}

/** Higher is a better match. 0 means no match. */
function scoreFields(q: string, fields: unknown[], phone?: string) {
  if (!q) return 0
  let best = 0
  for (const f of fields) {
    if (starts(f, q)) best = Math.max(best, 3)
    else if (includes(f, q)) best = Math.max(best, 2)
  }
  const d = digits(q)
  if (d.length >= 3 && phone && digits(phone).includes(d)) best = Math.max(best, 2)
  return best
}

function moneyHay(total: unknown) {
  const n = typeof total === 'number' ? total : Number(total)
  if (!Number.isFinite(n)) return []
  const formatted = money(n)
  return [String(n), formatted, formatted.replace(/[$,]/g, ''), n.toFixed(2)]
}

function quoteStatusLabel(q: Quote) {
  return QUOTE_STATUS[q.status]?.label ?? q.status
}

function invoiceStatusLabel(i: Invoice) {
  return INVOICE_STATUS[i.status]?.label ?? i.status
}

function customerMeta(c: SavedCustomer) {
  return [c.phone, c.email, c.address].map(text).filter(Boolean).join(' · ') || 'No details yet'
}

function quoteMeta(q: Quote) {
  return [`#${q.number}`, q.customer?.name, quoteStatusLabel(q)].map(text).filter(Boolean).join(' · ')
}

function jobMeta(j: Job, quoteNumber?: number) {
  const bits = [
    quoteNumber != null ? `Quote #${quoteNumber}` : '',
    j.customer?.name,
    jobStatusLabel(j),
  ]
  return bits.map(text).filter(Boolean).join(' · ')
}

function invoiceMeta(i: Invoice, revenue: boolean) {
  const bits = [invoiceLabel(i.number), i.customer?.name, invoiceStatusLabel(i)]
  if (revenue && Number.isFinite(i.total)) bits.push(money(i.total))
  return bits.map(text).filter(Boolean).join(' · ')
}

function rank<T>(rows: T[], score: (row: T) => number, tie: (a: T, b: T) => number) {
  return rows
    .map((row) => ({ row, s: score(row) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || tie(a.row, b.row))
    .slice(0, LIMIT)
    .map((x) => x.row)
}

function actionHits(query: string, customer?: { id: string, name: string }): SearchHit[] {
  const q = norm(query)
  const hits: SearchHit[] = []
  const newQuote: SearchHit = {
    id: 'action-new-quote',
    kind: 'action',
    title: 'New quote',
    meta: 'Start a quote',
    to: '/quotes?new=1',
    icon: 'i-lucide-file-plus',
  }
  const newJob: SearchHit = {
    id: 'action-new-job',
    kind: 'action',
    title: 'New job',
    meta: 'Start a service call',
    to: '/jobs/new',
    icon: 'i-lucide-calendar-plus',
  }
  if (!q || includes('new quote', q) || includes('quote', q) || q === 'new') hits.push(newQuote)
  if (!q || includes('new job', q) || includes('job', q) || q === 'new') hits.push(newJob)
  if (customer?.id) {
    const name = text(customer.name) || 'this customer'
    hits.push({
      id: `action-quote-for-${customer.id}`,
      kind: 'action',
      title: `New quote for ${name}`,
      meta: 'Opens a quote with this customer',
      to: `/customers/${customer.id}?new=1`,
      icon: 'i-lucide-file-plus',
      customerId: customer.id,
      customerName: name,
    })
  }
  return hits
}

function rememberedFromHit(hit: SearchHit): RememberedCustomer | null {
  if (hit.kind === 'action' || !hit.customerId) return null
  return { id: hit.customerId, title: text(hit.customerName) || hit.title }
}

function asRemembered(value?: CustomerHint | null): RememberedCustomer | null {
  if (!value) return null
  if ('kind' in value) return rememberedFromHit(value)
  const id = text(value.id)
  if (!id) return null
  return { id, title: text(value.title) || 'this customer' }
}

function sameCustomer(a: RememberedCustomer | null, b: RememberedCustomer | null) {
  return a?.id === b?.id && a?.title === b?.title
}

/**
 * Remember the last non-action row that belongs to a customer.
 * Hovering or arrowing onto "New quote for <Customer>" must not drop that
 * customer, or the action id changes and Enter opens a quote for someone else.
 * Returns the previous object when id and title are unchanged so a Vue ref
 * assignment cannot restart search.
 */
export function rememberCustomerHit(
  previous: CustomerHint | null,
  active?: SearchHit | null,
): RememberedCustomer | null {
  const kept = asRemembered(previous)
  const next = active ? rememberedFromHit(active) : null
  const prior = previous && !('kind' in previous) ? previous : kept
  if (!next) return prior
  if (sameCustomer(kept, next)) return prior
  return next
}

/**
 * Pick the customer a "New quote for …" action should use: the highlighted
 * row when it is (or belongs to) a customer, otherwise the first customer match.
 */
export function customerForAction(
  groups: SearchGroup[],
  highlighted?: CustomerHint | null,
): { id: string, name: string } | undefined {
  if (highlighted && 'customerId' in highlighted && highlighted.customerId) {
    return { id: highlighted.customerId, name: text(highlighted.customerName) || highlighted.title }
  }
  const remembered = asRemembered(highlighted)
  if (remembered) return { id: remembered.id, name: remembered.title }
  if (highlighted && 'kind' in highlighted && highlighted.kind === 'customer') {
    return { id: highlighted.id.replace(/^customer-/, ''), name: highlighted.title }
  }
  const first = groups.find((g) => g.id === 'customer')?.hits[0]
  if (first) return { id: first.id.replace(/^customer-/, ''), name: first.title }
  return undefined
}

/** Entity matches only. Independent of the remembered customer so Actions can
 *  change without rebuilding customer/quote/job/invoice rows. */
export function searchEntities(source: SearchSource, query: string): SearchGroup[] {
  const q = norm(query)
  const customers = Array.isArray(source.customers) ? source.customers : []
  const quotes = Array.isArray(source.quotes) ? source.quotes : []
  const jobs = Array.isArray(source.jobs) ? source.jobs : []
  const invoices = source.revenue && Array.isArray(source.invoices) ? source.invoices : []
  const quoteById = new Map(quotes.map((item) => [item.id, item]))

  const customerHits: SearchHit[] = rank(
    customers,
    (c) => scoreFields(q, [c.name, c.email, c.address], c.phone),
    (a, b) => text(a.name).localeCompare(text(b.name)),
  ).map((c) => ({
    id: `customer-${c.id}`,
    kind: 'customer' as const,
    title: text(c.name) || 'No name',
    meta: customerMeta(c),
    to: `/customers/${c.id}`,
    icon: 'i-lucide-contact',
    customerId: c.id,
    customerName: text(c.name) || 'No name',
  }))

  const quoteHits: SearchHit[] = rank(
    quotes,
    (item) => scoreFields(q, [
      String(item.number ?? ''),
      `#${item.number ?? ''}`,
      item.customer?.name,
      item.title,
      quoteStatusLabel(item),
      item.status,
    ]),
    (a, b) => (b.number ?? 0) - (a.number ?? 0),
  ).map((item) => ({
    id: `quote-${item.id}`,
    kind: 'quote' as const,
    title: text(item.customer?.name) || text(item.title) || `Quote #${item.number}`,
    meta: quoteMeta(item),
    to: `/q/${item.id}`,
    icon: 'i-lucide-file-text',
    customerId: item.customerId,
    customerName: text(item.customer?.name),
  }))

  const jobHits: SearchHit[] = rank(
    jobs,
    (j) => {
      const linked = j.quoteId ? quoteById.get(j.quoteId) : undefined
      return scoreFields(q, [
        j.id,
        linked ? String(linked.number) : '',
        linked ? `#${linked.number}` : '',
        j.customer?.name,
        j.description,
        jobStatusLabel(j),
        j.status,
      ])
    },
    (a, b) => text(b.createdAt).localeCompare(text(a.createdAt)),
  ).map((j) => {
    const linked = j.quoteId ? quoteById.get(j.quoteId) : undefined
    return {
      id: `job-${j.id}`,
      kind: 'job' as const,
      title: text(j.customer?.name) || text(j.description) || 'Job',
      meta: jobMeta(j, linked?.number),
      to: `/jobs/${j.id}`,
      icon: 'i-lucide-calendar',
      customerId: j.customerId,
      customerName: text(j.customer?.name),
    }
  })

  const invoiceHits: SearchHit[] = rank(
    invoices,
    (i) => scoreFields(q, [
      String(i.number ?? ''),
      invoiceLabel(i.number),
      i.customer?.name,
      invoiceStatusLabel(i),
      i.status,
      ...moneyHay(i.total),
    ]),
    (a, b) => (b.number ?? 0) - (a.number ?? 0),
  ).map((i) => ({
    id: `invoice-${i.id}`,
    kind: 'invoice' as const,
    title: text(i.customer?.name) || invoiceLabel(i.number),
    meta: invoiceMeta(i, source.revenue),
    to: `/invoices/${i.id}`,
    icon: 'i-lucide-receipt',
    customerId: i.customerId,
    customerName: text(i.customer?.name),
  }))

  const groups: SearchGroup[] = []
  if (q) {
    if (customerHits.length) groups.push({ id: 'customer', label: 'Customers', hits: customerHits })
    if (quoteHits.length) groups.push({ id: 'quote', label: 'Quotes', hits: quoteHits })
    if (jobHits.length) groups.push({ id: 'job', label: 'Jobs', hits: jobHits })
    if (invoiceHits.length) groups.push({ id: 'invoice', label: 'Invoices', hits: invoiceHits })
  }
  return groups
}

export function withActionGroups(
  entityGroups: SearchGroup[],
  query: string,
  highlighted?: CustomerHint | null,
): SearchGroup[] {
  const q = norm(query)
  const groups = entityGroups.slice()
  const forCustomer = q ? customerForAction(groups, highlighted) : undefined
  const actions = actionHits(query, forCustomer)
  if (actions.length) {
    const actionGroup = { id: 'actions' as const, label: 'Actions', hits: actions }
    // Empty query, or a query that only matches actions: keep Actions first.
    // When entity rows exist, put Actions last so Enter opens the match.
    if (!groups.length) groups.unshift(actionGroup)
    else groups.push(actionGroup)
  }
  return groups
}

export function searchCompany(source: SearchSource, query: string, highlighted?: CustomerHint | null): SearchGroup[] {
  return withActionGroups(searchEntities(source, query), query, highlighted)
}

export function flattenHits(groups: SearchGroup[]): SearchHit[] {
  return groups.flatMap((g) => g.hits)
}

/** True when ⌘K / Ctrl+K should leave the focused field alone. */
export function isTypingTarget(target: EventTarget | null) {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: string, isContentEditable?: boolean, closest?: (s: string) => unknown }
  const tag = (el.tagName || '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable) return true
  return typeof el.closest === 'function' && !!el.closest('[contenteditable=""], [contenteditable="true"]')
}
