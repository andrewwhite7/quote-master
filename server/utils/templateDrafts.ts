// Draft quote templates from one company's price book and its own quotes.
// Prices are copied off the catalog item. Nothing here rounds or invents one.
// The model is asked for item ids only; a price on its reply is ignored.
// Quote history contributes item ids, counts, tiers, and outcomes.

import {
  ACCEPTED_WEIGHT,
  aggregateQuoteHistory,
  briefQuotes,
  catalogIdsOnQuotes,
  quoteEvidenceFor,
  type DraftQuoteStats,
  type QuoteHistory,
  type QuoteHistoryRow,
  type QuoteLayout,
} from './templateDraftQuotes'

export class DraftError extends Error {
  constructor(public statusCode: number, message: string) { super(message) }
}

/** Per company, per day. A draft pass is one model call, not a dictation clip. */
export const DRAFT_DAILY_LIMIT = 8
/**
 * Internal platform cap for this company's draft passes in the calendar month,
 * in cents. Same included amount as the transcription cap (#326). This one
 * stops when the estimate reaches it. It is not a customer price.
 */
export const DRAFT_MONTH_CAP_CENTS = 500
export const DRAFT_RESERVE_CENTS = 1

export interface ImportedItem {
  id: string
  name: string
  category: string
  description?: string
  customerName?: string
  /** The catalog number, unchanged. */
  price: number
  cost?: number
  hcpId: string
}

export interface ImportedJob {
  id: string
  itemIds: string[]
}

export interface CatalogRow {
  id: string
  deleted?: boolean
  hcp_external_id?: string | null
  data?: unknown
}

export interface JobRow {
  id: string
  data?: unknown
}

export interface DraftLine {
  id: string
  catalogId: string
  name: string
  description?: string
  qty: number
  price: number
  cost?: number
}

export interface DraftOption {
  id: string
  tier: string
  name: string
  tagline: string
  badge: string
  features: string[]
  items: DraftLine[]
}

export interface DraftTemplate {
  name: string
  category: string
  options: DraftOption[]
  addOnIds: string[]
}

export interface DraftEvidence {
  note: string
  items: { id: string, name: string, price: number }[]
  jobs: { id: string, itemIds: string[] }[]
  quotes?: DraftQuoteStats
}

export interface StoredDraft {
  id: string
  template: DraftTemplate
  evidence: DraftEvidence
}

export interface AnalysisBrief {
  items: { id: string, name: string, category: string, price: string }[]
  jobs: { id: string, itemIds: string[] }[]
  quotes?: {
    together: { itemIds: string[], sent: number, accepted: number, weight: number }[]
    layouts: QuoteLayout[]
  }
}

export interface RawDraft {
  name?: unknown
  category?: unknown
  note?: unknown
  options?: unknown
  addOnIds?: unknown
  evidenceItemIds?: unknown
  evidenceJobIds?: unknown
}

export interface AnalyzeResult {
  drafts: RawDraft[]
  usage?: { inputTokens?: number, outputTokens?: number }
}

export interface OfficeCaller { userId: string, orgId: string }

export interface TemplateDraftDeps {
  authorize: () => Promise<OfficeCaller>
  configured: () => boolean
  loadItems: (orgId: string) => Promise<ImportedItem[]>
  loadQuotes: (orgId: string) => Promise<QuoteHistoryRow[]>
  loadCatalogItems: (orgId: string, ids: string[]) => Promise<ImportedItem[]>
  loadJobs: (orgId: string, items: ImportedItem[]) => Promise<ImportedJob[]>
  takeSlot: (orgId: string, userId: string) => Promise<number | null>
  settle: (slotId: number, orgId: string, cents: number) => Promise<void>
  analyze: (brief: AnalysisBrief) => Promise<AnalyzeResult>
  replaceDrafts: (orgId: string, userId: string, drafts: StoredDraft[]) => Promise<void>
  log?: (line: string) => void
}

const TIERS = ['Good', 'Better', 'Best']

export function priceText(n: number): string {
  return JSON.stringify(n)
}

/**
 * gpt-4o-mini list rates, used only to estimate platform spend.
 * $0.15 / 1M input tokens and $0.60 / 1M output tokens. Not a customer price.
 * A missing or nonsense usage still counts as one cent, and one call cannot
 * book more than 50 cents.
 */
export function estimateCents(usage?: { inputTokens?: number, outputTokens?: number }): number {
  const input = usage?.inputTokens ?? 0
  const output = usage?.outputTokens ?? 0
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return 1
  const cents = (input * 15 + output * 60) / 1_000_000
  return Math.min(50, Math.max(1, Math.ceil(cents)))
}

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max)
}

function catalogItem(row: CatalogRow, requireImported: boolean): ImportedItem | null {
  if (row.deleted) return null
  if (requireImported && !row.hcp_external_id) return null
  if (!row.data || typeof row.data !== 'object') return null
  const data = row.data as Record<string, unknown>
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name || typeof data.price !== 'number' || !Number.isFinite(data.price)) return null
  const item: ImportedItem = {
    id: row.id,
    name,
    category: typeof data.category === 'string' ? data.category : '',
    price: data.price,
    hcpId: typeof row.hcp_external_id === 'string' ? row.hcp_external_id : '',
  }
  if (typeof data.description === 'string' && data.description.trim()) item.description = data.description
  if (typeof data.customerName === 'string' && data.customerName.trim()) item.customerName = data.customerName
  if (typeof data.cost === 'number' && Number.isFinite(data.cost)) item.cost = data.cost
  return item
}

/** Imported price-book rows only. A hand-entered item is not in this list. */
export function rowsToItems(rows: CatalogRow[]): ImportedItem[] {
  return rows.flatMap(row => {
    const item = catalogItem(row, true)
    return item ? [item] : []
  })
}

/** Any current catalog row with a real price, including items that were not imported. */
export function rowsToCatalog(rows: CatalogRow[]): ImportedItem[] {
  return rows.flatMap(row => {
    const item = catalogItem(row, false)
    return item ? [item] : []
  })
}

/** Imported jobs only. Customer names and job-line prices are not copied. */
export function rowsToJobs(rows: JobRow[], items: ImportedItem[]): ImportedJob[] {
  const byId = new Set(items.map(item => item.id))
  const byName = new Map(items.map(item => [item.name.trim().toLowerCase(), item.id]))
  const out: ImportedJob[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!row.data || typeof row.data !== 'object' || seen.has(row.id)) continue
    const data = row.data as Record<string, unknown>
    const source = data.source ?? data.importedFrom
    if (source !== 'housecall') continue
    const ids: string[] = []
    const lines = Array.isArray(data.items) ? data.items : []
    for (const line of lines) {
      if (!line || typeof line !== 'object') continue
      const rec = line as Record<string, unknown>
      let id = ''
      if (typeof rec.catalogId === 'string' && byId.has(rec.catalogId)) id = rec.catalogId
      else if (typeof rec.name === 'string') id = byName.get(rec.name.trim().toLowerCase()) ?? ''
      if (id && !ids.includes(id)) ids.push(id)
    }
    if (!ids.length) continue
    seen.add(row.id)
    out.push({ id: row.id, itemIds: ids })
  }
  return out
}

export function buildBrief(items: ImportedItem[], jobs: ImportedJob[], history?: QuoteHistory): AnalysisBrief {
  const ids = new Set(items.map(item => item.id))
  const brief: AnalysisBrief = {
    items: items.slice(0, 400).map(item => ({
      id: item.id,
      name: item.name,
      category: item.category,
      price: priceText(item.price),
    })),
    jobs: jobs.slice(0, 200).map(job => ({
      id: job.id,
      itemIds: job.itemIds.filter(id => ids.has(id)),
    })).filter(job => job.itemIds.length > 0),
  }
  const quotes = history ? briefQuotes(history) : undefined
  if (quotes) brief.quotes = quotes
  return brief
}

function lineFrom(item: ImportedItem): DraftLine {
  const line: DraftLine = {
    id: crypto.randomUUID(),
    catalogId: item.id,
    name: item.customerName || item.name,
    qty: 1,
    price: item.price,
  }
  if (item.description) line.description = item.description
  if (item.cost !== undefined) line.cost = item.cost
  return line
}

function evidenceFor(ids: string[], jobs: ImportedJob[], items: ImportedItem[], note: string, history?: QuoteHistory): DraftEvidence {
  const byId = new Map(items.map(item => [item.id, item]))
  const used = new Set(ids)
  const quotes = history ? quoteEvidenceFor([...used], history) : null
  return {
    note,
    items: [...used].flatMap(id => {
      const item = byId.get(id)
      return item ? [{ id, name: item.name, price: item.price }] : []
    }),
    jobs: jobs
      .filter(job => job.itemIds.some(id => used.has(id)))
      .map(job => ({ id: job.id, itemIds: job.itemIds.filter(id => byId.has(id)) })),
    ...(quotes ? { quotes } : {}),
  }
}

function asDraft(template: DraftTemplate, evidence: DraftEvidence): StoredDraft {
  return { id: `draft-${crypto.randomUUID()}`, template, evidence }
}

function draftFromLayout(layout: QuoteLayout, items: ImportedItem[], jobs: ImportedJob[], history: QuoteHistory): StoredDraft | null {
  const byId = new Map(items.map(item => [item.id, item]))
  const options: DraftOption[] = []
  for (const option of layout.options.slice(0, 8)) {
    const lines = option.itemIds.flatMap(id => {
      const item = byId.get(id)
      return item ? [lineFrom(item)] : []
    })
    if (!lines.length) continue
    options.push({
      id: crypto.randomUUID(),
      tier: option.tier || TIERS[options.length] || `Option ${options.length + 1}`,
      name: lines[0]!.name,
      tagline: '',
      badge: '',
      features: [],
      items: lines,
    })
  }
  if (!options.length) return null
  const usedOptionIds = new Set(options.flatMap(option => option.items.map(line => line.catalogId)))
  const addOnIds = layout.addOnIds.filter(id => byId.has(id) && !usedOptionIds.has(id)).slice(0, 30)
  const category = byId.get(options[0]!.items[0]!.catalogId)?.category || ''
  const accepted = layout.accepted
  const sent = layout.sent
  const note = accepted
    ? `Grouped from ${accepted} accepted ${accepted === 1 ? 'quote' : 'quotes'}${sent ? ` and ${sent} sent ${sent === 1 ? 'quote' : 'quotes'}` : ''}.`
    : `Grouped from ${sent} sent ${sent === 1 ? 'quote' : 'quotes'}.`
  return asDraft({
    name: category || options[0]!.name,
    category,
    options,
    addOnIds,
  }, evidenceFor([...usedOptionIds, ...addOnIds], jobs, items, note, history))
}

/** When the model returns nothing usable, group the company's own items. Quote layouts win when they are repeated or accepted. */
export function draftsFromPatterns(items: ImportedItem[], jobs: ImportedJob[], history?: QuoteHistory): StoredDraft[] {
  if (history) {
    const strong = history.layouts.filter(layout => layout.weight >= ACCEPTED_WEIGHT || layout.sent + layout.accepted >= 2)
    const fromQuotes = strong.flatMap(layout => {
      const draft = draftFromLayout(layout, items, jobs, history)
      return draft ? [draft] : []
    }).slice(0, 8)
    if (fromQuotes.length) return fromQuotes
  }
  const byCat = new Map<string, ImportedItem[]>()
  for (const item of items) {
    const category = item.category || 'Services'
    const list = byCat.get(category) ?? []
    list.push(item)
    byCat.set(category, list)
  }
  const drafts: StoredDraft[] = []
  for (const [category, group] of byCat) {
    if (group.length < 2) continue
    const ordered = [...group].sort((a, b) => a.price - b.price || a.name.localeCompare(b.name))
    const optionIds = new Set(ordered.map(item => item.id))
    const addOnIds: string[] = []
    for (const job of jobs) {
      if (!job.itemIds.some(id => optionIds.has(id))) continue
      for (const id of job.itemIds) {
        if (!optionIds.has(id) && !addOnIds.includes(id)) addOnIds.push(id)
      }
    }
    const template: DraftTemplate = {
      name: category,
      category,
      addOnIds,
      options: ordered.map((item, index) => ({
        id: crypto.randomUUID(),
        tier: TIERS[index] ?? `Option ${index + 1}`,
        name: item.name,
        tagline: '',
        badge: '',
        features: [],
        items: [lineFrom(item)],
      })),
    }
    const note = addOnIds.length
      ? `${ordered.length} options from ${category}, plus ${addOnIds.length === 1 ? 'an add-on' : 'add-ons'} that show up on the same imported jobs.`
      : `${ordered.length} options from ${category}, in price order.`
    drafts.push(asDraft(template, evidenceFor([...optionIds, ...addOnIds], jobs, items, note, history)))
  }
  return drafts.slice(0, 8)
}

function itemIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((id): id is string => typeof id === 'string')
}

/** The note is shown to the owner. A price the model wrote is not a catalog price, so it is dropped. */
function safeNote(value: unknown, fallback: string): string {
  const text = clip(value, 240).replace(/\$\s?\d[\d,]*(?:\.\d+)?/g, '').replace(/\s{2,}/g, ' ').trim()
  return text || fallback
}

/** Used when the model leaves the note blank. It names only the sources this draft actually used. */
function sourceNote(ids: string[], items: ImportedItem[], history?: QuoteHistory): string {
  const byId = new Map(items.map(item => [item.id, item]))
  const used = [...new Set(ids)].flatMap(id => {
    const item = byId.get(id)
    return item ? [item] : []
  })
  const quotedIds = new Set<string>()
  for (const signal of history?.signals ?? []) {
    for (const option of signal.options) for (const id of option.itemIds) quotedIds.add(id)
    for (const id of signal.addOnIds) quotedIds.add(id)
    for (const id of signal.pickedIds) quotedIds.add(id)
    for (const group of signal.groups) for (const id of group) quotedIds.add(id)
  }
  const imported = used.some(item => item.hcpId)
  const quoted = used.some(item => quotedIds.has(item.id))
  if (quoted && imported) return "Grouped from this company's quotes and price book."
  if (quoted) return "Grouped from this company's quotes."
  if (imported) return 'Grouped from the imported price book.'
  return "Grouped from this company's items."
}

/** Keep only item ids that belong to this company. Prices come from those items. */
export function materialize(raw: unknown, items: ImportedItem[], jobs: ImportedJob[], history?: QuoteHistory): StoredDraft[] {
  const drafts = raw && typeof raw === 'object' && Array.isArray((raw as { drafts?: unknown }).drafts)
    ? (raw as { drafts: RawDraft[] }).drafts
    : []
  const byId = new Map(items.map(item => [item.id, item]))
  const out: StoredDraft[] = []
  for (const draft of drafts.slice(0, 8)) {
    if (!draft || typeof draft !== 'object') continue
    const options: DraftOption[] = []
    const optionList = Array.isArray(draft.options) ? draft.options : []
    for (const option of optionList.slice(0, 8)) {
      if (!option || typeof option !== 'object') continue
      const rec = option as { tier?: unknown, name?: unknown, tagline?: unknown, itemIds?: unknown }
      const lines = itemIds(rec.itemIds).slice(0, 12).flatMap(id => {
        const item = byId.get(id)
        return item ? [lineFrom(item)] : []
      })
      if (!lines.length) continue
      options.push({
        id: crypto.randomUUID(),
        tier: clip(rec.tier, 40) || TIERS[options.length] || `Option ${options.length + 1}`,
        name: clip(rec.name, 120) || lines[0]!.name,
        tagline: clip(rec.tagline, 160),
        badge: '',
        features: [],
        items: lines,
      })
    }
    if (!options.length) continue
    const addOnIds = itemIds(draft.addOnIds).filter((id, index, all) => byId.has(id) && all.indexOf(id) === index).slice(0, 30)
    const used = [...options.flatMap(option => option.items.map(line => line.catalogId)), ...addOnIds]
    const evidence = evidenceFor(used, jobs, items, safeNote(draft.note, sourceNote(used, items, history)), history)
    out.push(asDraft({
      name: clip(draft.name, 120) || options[0]!.name,
      category: clip(draft.category, 80) || byId.get(options[0]!.items[0]!.catalogId)?.category || '',
      options,
      addOnIds,
    }, evidence))
  }
  return out
}

export function pricesMatch(drafts: StoredDraft[], items: ImportedItem[]): boolean {
  const byId = new Map(items.map(item => [item.id, item]))
  for (const draft of drafts) {
    for (const id of draft.template.addOnIds) if (!byId.has(id)) return false
    for (const option of draft.template.options) {
      for (const line of option.items) {
        const item = byId.get(line.catalogId)
        if (!item || item.price !== line.price) return false
        if (item.cost !== undefined && line.cost !== item.cost) return false
      }
    }
    for (const ev of draft.evidence.items) {
      const item = byId.get(ev.id)
      if (!item || item.price !== ev.price) return false
    }
  }
  return true
}

export async function handleTemplateDrafts(deps: TemplateDraftDeps): Promise<{ created: number }> {
  const started = Date.now()
  const office = await deps.authorize()
  if (!deps.configured()) throw new DraftError(503, 'Template drafts aren’t configured.')
  const [imported, quoteRows] = await Promise.all([
    deps.loadItems(office.orgId),
    deps.loadQuotes(office.orgId),
  ])
  const importedIds = new Set(imported.map(item => item.id))
  const missing = catalogIdsOnQuotes(quoteRows, office.orgId).filter(id => !importedIds.has(id))
  const extra = missing.length ? await deps.loadCatalogItems(office.orgId, missing.slice(0, 80)) : []
  const items = mergeItems(imported, extra)
  if (!items.length) throw new DraftError(400, 'Import a price book before drafting templates.')
  const history = aggregateQuoteHistory(quoteRows, office.orgId, new Set(items.map(item => item.id)))
  const jobs = await deps.loadJobs(office.orgId, items)
  const slot = await deps.takeSlot(office.orgId, office.userId)
  if (slot == null) throw new DraftError(429, 'Template drafts are paused for this company until the limit resets.')
  let result: AnalyzeResult
  try {
    result = await deps.analyze(buildBrief(items, jobs, history))
  } catch (err) {
    deps.log?.(`[template-drafts] failed ${Date.now() - started}ms items=${items.length} quotes=${history.signals.length}`)
    if (err instanceof DraftError) throw err
    throw new DraftError(502, 'Couldn’t draft templates. Try again in a moment.')
  }
  const fromModel = materialize(result, items, jobs, history)
  const drafts = fromModel.length ? fromModel : draftsFromPatterns(items, jobs, history)
  if (!drafts.length) {
    await deps.settle(slot, office.orgId, estimateCents(result.usage))
    deps.log?.(`[template-drafts] ok ${Date.now() - started}ms items=${items.length} quotes=${history.signals.length} drafts=0`)
    return { created: 0 }
  }
  if (!pricesMatch(drafts, items)) throw new DraftError(500, 'Could not keep the draft prices exact.')
  await deps.replaceDrafts(office.orgId, office.userId, drafts)
  await deps.settle(slot, office.orgId, estimateCents(result.usage))
  deps.log?.(`[template-drafts] ok ${Date.now() - started}ms items=${items.length} quotes=${history.signals.length} drafts=${drafts.length}`)
  return { created: drafts.length }
}

/** Imported items first. Quoted items that are not already in that list fill the rest, up to 400. */
function mergeItems(imported: ImportedItem[], extra: ImportedItem[]): ImportedItem[] {
  const seen = new Set(imported.map(item => item.id))
  const extras: ImportedItem[] = []
  for (const item of extra) {
    if (!item.id || seen.has(item.id)) continue
    seen.add(item.id)
    extras.push(item)
    if (extras.length === 80) break
  }
  return [...imported.slice(0, 400 - extras.length), ...extras]
}
