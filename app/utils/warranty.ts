// The warranty register's brain: which coverage a job sold, and what is
// still covered today. Pure functions only — the store (useStore.ts) owns
// state; everything here is unit-tested in tests/unit/warranty.test.ts.
//
// Terms come from a map keyed by the sold option (the Dec 4, 2026 spring
// ladder), never from template feature bullets (prose lies: the High-Cycle
// bullets mention parts that option doesn't include). Line items decide
// WHICH components exist; the option decides their terms.

import type { CatalogItem, Job, LineItem, Quote, QuoteOption, WarrantyComponent, WarrantyComponentCategory, WarrantyRecord } from './types'
import type { WarrantyStatusKey } from './status'
import { dayKey, fromDayKey } from './jobs'
import { digits } from './customers'

/** Months of coverage; null = lifetime. */
export interface OptionTerms {
  springs: number | null
  /** Missing = use the parts column. */
  rollers?: number | null
  /**
   * Missing = same as the springs term (springs-only options: add-ons
   * inherit the springs term — Andrew, Dec 4 2026). null = this option
   * carries no parts term at all (Lifetime Springs Only): parts fall back
   * to per-item terms/defaults.
   */
  parts?: number | null
}

const normName = (s: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ')

/** The ladder, encoded once. Keys are normalized option names. */
export const OPTION_TERMS: Record<string, OptionTerms> = {
  // Production template names (Dec 4, 2026).
  'single spring replacement': { springs: 24 },
  'standard spring pair': { springs: 24 },
  'high-cycle spring pair': { springs: 60 },
  'system refresh': { springs: 60, rollers: 60, parts: 60 },
  'premium spring renewal': { springs: null, rollers: null, parts: 60 },
  'ultimate quiet rebuild': { springs: null, rollers: null, parts: 120 },
  'lifetime springs only': { springs: null, parts: null },
  // Seed template names (same ladder, shorter names).
  'standard': { springs: 24 },
  'high-cycle': { springs: 60 },
  'lifetime duramaster': { springs: null, parts: null },
}

/**
 * Fallback terms for a line with no sold option (standalone or quote-less
 * jobs). A record is still created so the office can correct it; those
 * components are badged "verify" via their note.
 */
export const CATEGORY_DEFAULTS: Partial<Record<WarrantyComponentCategory, number>> = {
  springs: 24, rollers: 24, cables: 24, drums: 24, bearings: 24, hinges: 24, tube: 24, other: 24,
}

/** "Lifetime spring warranty" → null months; "5-year …" → 60; no match → undefined. */
export function parseWarrantyText(text?: string): { months: number | null } | undefined {
  if (!text) return undefined
  if (/lifetime/i.test(text)) return { months: null }
  const y = text.match(/(\d+(?:\.\d+)?)\s*-?\s*years?\b/i)
  if (y) return { months: Math.round(Number(y[1]) * 12) }
  const m = text.match(/(\d+)\s*-?\s*months?\b/i)
  if (m) return { months: Number(m[1]) }
  return undefined
}

/** Terms for a sold option: by name first, then its warranty text (springs term only). */
export function termsForOption(option?: QuoteOption): OptionTerms | undefined {
  if (!option) return undefined
  const byName = OPTION_TERMS[normName(option.name)]
  if (byName) return byName
  const parsed = parseWarrantyText(option.warranty)
  if (parsed) return { springs: parsed.months, parts: null }
  return undefined
}

const LABOR_IDS = new Set([
  'opn-lab', 'opn-minor', 'opn-major', 'opn-prog',
  'hw-cd', 'hw-br', 'hw-bb', 'hw-ta', 'hw-ws',
  'door-lab', 'door-haul', 'door-haul-1', 'diag', 'tune-add', 'tune-std', 'club-yr', 'after-hours',
])
const SPRING_IDS = new Set(['spr-1', 'spr-2', 'spr-3', 'spr-heavy'])
const NO_COMPONENT = /\b(labor|diagnostic|tune-?up|haul|club|programming|service call|repair)\b/i

/**
 * Which component categories a job line installs (usually zero or one; the
 * cables+drums bundle yields two). Labor and services install nothing
 * warrantable and return []. Matching is catalogId first, then name
 * keywords — production pricebook items exist as data, not seed code, so
 * their names have to carry them.
 */
export function mapLineCategories(line: Pick<LineItem, 'name' | 'catalogId'>): WarrantyComponentCategory[] {
  const id = line.catalogId ?? ''
  const name = (line.name || '').toLowerCase()
  if (LABOR_IDS.has(id) || NO_COMPONENT.test(name)) return []
  if (name.includes('strut')) return ['strut']
  if (id.startsWith('opn-') || name.includes('opener')) return ['opener']
  if (id === 'door-16x7' || id === 'door-8x7') return ['door']
  if (SPRING_IDS.has(id) || name.includes('spring')) return ['springs']
  if (id === 'rollers' || name.includes('roller')) return ['rollers']
  if (/cables?\s*(\+|&|\band\b)\s*drums?/i.test(name)) return ['cables', 'drums']
  if (name.includes('drum')) return ['drums']
  if (name.includes('cable')) return ['cables']
  if (name.includes('bearing')) return ['bearings']
  if (name.includes('hinge') || name.includes('quiet kit')) return ['hinges']
  if (name.includes('tube') || name.includes('shaft')) return ['tube']
  return []
}

/** Add calendar months to a YYYY-MM-DD day key, clamping the day of month. */
export function addMonthsDayKey(key: string, months: number): string {
  const d = fromDayKey(key)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + months)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, lastDay))
  return dayKey(d)
}

/** Expiry day key for a term starting on startDate; null when lifetime. */
export const expiryFor = (startDate: string, termMonths: number | null): string | null =>
  termMonths === null ? null : addMonthsDayKey(startDate, termMonths)

export const termLabel = (months: number | null): string => {
  if (months === null) return 'Lifetime'
  if (months % 12 === 0) return `${months / 12} year${months === 12 ? '' : 's'}`
  return `${months} months`
}

const daysBetween = (a: string, b: string) => Math.round((fromDayKey(b).getTime() - fromDayKey(a).getTime()) / 86_400_000)

/** A component's coverage status today. Coverage runs THROUGH expiresAt. */
export function componentStatus(c: WarrantyComponent, today = dayKey()): WarrantyStatusKey {
  if (c.supersededAt) return 'superseded'
  if (c.coverage === 'none') return 'none'
  if (c.coverage === 'manufacturer') return 'manufacturer'
  if (c.lifetime || c.termMonths === null || !c.expiresAt) return 'lifetime'
  if (today > c.expiresAt) return 'expired'
  return daysBetween(today, c.expiresAt) <= 90 ? 'expiring' : 'covered'
}

const ACTIVE: WarrantyStatusKey[] = ['covered', 'lifetime', 'expiring', 'manufacturer']

/** Record-level roll-up for register filters and sorting. */
export function recordStatus(r: WarrantyRecord, today = dayKey()): 'voided' | 'expiring' | 'covered' | 'expired' | 'none' {
  if (r.voidedAt) return 'voided'
  const live = r.components.filter((c) => !c.supersededAt)
  if (live.some((c) => componentStatus(c, today) === 'expiring')) return 'expiring'
  if (live.some((c) => ACTIVE.includes(componentStatus(c, today)))) return 'covered'
  if (live.some((c) => componentStatus(c, today) === 'expired')) return 'expired'
  return 'none'
}

export const hasOpenClaim = (r: WarrantyRecord) => r.claims.some((c) => !c.resolvedAt)

/** A covered component re-timed by hand (the office override path). */
export function retimeComponent(c: WarrantyComponent, termMonths: number | null, startDate: string): WarrantyComponent {
  return {
    ...c,
    coverage: 'covered',
    termMonths,
    lifetime: termMonths === null,
    expiresAt: expiryFor(startDate, termMonths),
  }
}

interface BuiltComponents { components: WarrantyComponent[], notes: string[] }

/**
 * The components a job's lines install, with terms. Pure: same input, same
 * output. Duplicate categories on the same equipment collapse into one
 * component keeping the strongest coverage.
 */
export function buildComponents(input: {
  items: LineItem[]
  option?: QuoteOption
  catalog: CatalogItem[]
  equipmentId?: string
  startDate: string
}): BuiltComponents {
  const terms = termsForOption(input.option)
  const byKey = new Map<string, WarrantyComponent>()
  const notes: string[] = []

  const optionTermFor = (category: WarrantyComponentCategory): { found: boolean, months: number | null } => {
    if (!terms) return { found: false, months: 0 }
    if (category === 'springs') return { found: true, months: terms.springs }
    if (category === 'rollers' && terms.rollers !== undefined) return { found: true, months: terms.rollers }
    if (terms.parts === null) return { found: false, months: 0 }
    if (terms.parts !== undefined) return { found: true, months: terms.parts }
    return { found: true, months: terms.springs }
  }

  const strength = (c: WarrantyComponent) =>
    c.coverage === 'none' ? -1 : c.coverage === 'manufacturer' ? 0 : c.termMonths === null ? Number.MAX_SAFE_INTEGER : c.termMonths

  for (const line of input.items) {
    const categories = mapLineCategories(line)
    if (!categories.length) continue
    if (categories.includes('springs') && (line.qty || 1) >= 2) {
      const note = 'Springs line qty 2 or more — verify whether this covered two doors.'
      if (!notes.includes(note)) notes.push(note)
    }
    for (const category of categories) {
      let component: WarrantyComponent
      const base = {
        key: category,
        category,
        label: line.name,
        ...(line.catalogId ? { catalogId: line.catalogId } : {}),
        ...(input.equipmentId ? { equipmentId: input.equipmentId } : {}),
      }
      if (category === 'strut') {
        // Sold with no warranty, always — even inside a package.
        component = { ...base, termMonths: 0, lifetime: false, expiresAt: null, coverage: 'none' }
      } else if (category === 'opener') {
        // The maker's warranty; the register invents no dates for it.
        component = { ...base, termMonths: null, lifetime: false, expiresAt: null, coverage: 'manufacturer' }
      } else {
        const fromOption = optionTermFor(category)
        const item = line.catalogId ? input.catalog.find((c) => c.id === line.catalogId) : undefined
        const fromItem = fromOption.found ? undefined : parseWarrantyText(item?.warranty)
        let months: number | null
        let note: string | undefined
        if (fromOption.found) months = fromOption.months
        else if (fromItem) months = fromItem.months
        else if (category === 'door') {
          // Door terms are not configured anywhere today; never invent one.
          component = { ...base, termMonths: 0, lifetime: false, expiresAt: null, coverage: 'none', notes: 'No warranty term set — verify' }
          const prev = byKey.get(component.key)
          if (!prev || strength(component) > strength(prev)) byKey.set(component.key, component)
          continue
        } else {
          months = CATEGORY_DEFAULTS[category] ?? 24
          note = 'Term from pricebook default — verify'
        }
        component = {
          ...base,
          termMonths: months,
          lifetime: months === null,
          expiresAt: expiryFor(input.startDate, months),
          coverage: 'covered',
          ...(note ? { notes: note } : {}),
        }
      }
      const prev = byKey.get(component.key)
      if (!prev || strength(component) > strength(prev)) byKey.set(component.key, component)
    }
  }
  return { components: [...byKey.values()], notes }
}

/** The option a job was sold from, when it can still be known. */
function soldOption(job: Job, quote?: Quote): QuoteOption | undefined {
  if (!quote || job.quoteId !== quote.id) return undefined
  if (quote.approval) return quote.options.find((o) => o.id === quote.approval!.optionId)
  return quote.options.length === 1 ? quote.options[0] : undefined
}

/** The deterministic record id for a job's warranty record. */
export const warrantyIdForJob = (jobId: string) => `w_${jobId}`

/**
 * Build the record for a job (not yet stored). Undefined when the job
 * installed nothing warrantable (e.g. a diagnostic-only visit) — the
 * register holds no empty records.
 */
export function buildWarrantyRecord(job: Job, quote: Quote | undefined, catalog: CatalogItem[], nowIso: string): WarrantyRecord | undefined {
  const option = soldOption(job, quote)
  const startDate = dayKey(new Date(job.completedAt ?? job.updatedAt))
  const { components, notes } = buildComponents({ items: job.items, option, catalog, equipmentId: job.equipmentId, startDate })
  if (!components.length) return undefined
  return {
    id: warrantyIdForJob(job.id),
    source: 'job',
    jobId: job.id,
    ...(job.quoteId ? { quoteId: job.quoteId } : {}),
    ...(job.invoiceId ? { invoiceId: job.invoiceId } : {}),
    ...(job.customerId ? { customerId: job.customerId } : {}),
    customer: { ...job.customer },
    serviceAddress: job.serviceAddress,
    ...(job.equipmentId ? { equipmentId: job.equipmentId } : {}),
    ...(option ? { optionName: option.name } : {}),
    startDate,
    components,
    claims: [],
    ...(notes.length ? { notes: notes.join('\n') } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
  }
}

/**
 * Idempotent generation over a records list (pure, so the store can use it
 * for both the completion hook and the reconcile pass): if a record for
 * this job already exists — even a voided one — nothing changes, so
 * voiding is regeneration-proof. A fresh record supersedes older records'
 * components of the same category on the same equipment.
 */
export function ensureWarrantyRecord(
  records: WarrantyRecord[],
  job: Job,
  quote: Quote | undefined,
  catalog: CatalogItem[],
  nowIso: string,
): { records: WarrantyRecord[], record?: WarrantyRecord, created: boolean } {
  const existing = records.find((r) => r.id === warrantyIdForJob(job.id))
  if (existing) return { records, record: existing, created: false }
  const record = buildWarrantyRecord(job, quote, catalog, nowIso)
  if (!record) return { records, created: false }
  const next = records.map((r) => {
    if (r.voidedAt) return r
    let changed = false
    const components = r.components.map((c) => {
      if (c.supersededAt || !c.equipmentId) return c
      const replaced = record.components.some((n) => n.category === c.category && n.equipmentId === c.equipmentId)
      if (!replaced) return c
      changed = true
      return { ...c, supersededAt: record.startDate, supersededByJobId: job.id }
    })
    return changed ? { ...r, components, updatedAt: nowIso } : r
  })
  return { records: [record, ...next], record, created: true }
}

/** Register search: name/address substring, phone by digits — the customer-search semantics. */
export function searchWarranties(records: WarrantyRecord[], q: string): WarrantyRecord[] {
  const s = (q || '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!s) return records
  const d = digits(q)
  return records.filter((r) =>
    r.customer.name.toLowerCase().includes(s)
    || r.serviceAddress.toLowerCase().includes(s)
    || r.customer.address.toLowerCase().includes(s)
    || (d.length >= 3 && digits(r.customer.phone).includes(d)))
}

/** Register order: still-covered first (soonest expiry first), then the rest newest-first; voided last. */
export function sortForRegister(records: WarrantyRecord[], today = dayKey()): WarrantyRecord[] {
  const soonestExpiry = (r: WarrantyRecord) => r.components
    .filter((c) => !c.supersededAt && c.coverage === 'covered' && c.expiresAt)
    .map((c) => c.expiresAt!)
    .sort()[0] ?? '9999-12-31'
  const rank = (r: WarrantyRecord) => r.voidedAt ? 2 : recordStatus(r, today) === 'covered' || recordStatus(r, today) === 'expiring' ? 0 : 1
  return [...records].sort((a, b) =>
    rank(a) - rank(b)
    || (rank(a) === 0 ? soonestExpiry(a).localeCompare(soonestExpiry(b)) : b.startDate.localeCompare(a.startDate)))
}

/** What currently covers one piece of equipment: the newest live component per category. */
export function currentCoverageForEquipment(
  records: WarrantyRecord[],
  equipmentId: string,
  today = dayKey(),
): Array<{ record: WarrantyRecord, component: WarrantyComponent }> {
  const byCategory = new Map<WarrantyComponentCategory, { record: WarrantyRecord, component: WarrantyComponent }>()
  const sorted = [...records]
    .filter((r) => !r.voidedAt)
    .sort((a, b) => b.startDate.localeCompare(a.startDate))
  for (const record of sorted) {
    for (const component of record.components) {
      if (component.equipmentId !== equipmentId || component.supersededAt) continue
      if (!ACTIVE.includes(componentStatus(component, today))) continue
      if (!byCategory.has(component.category)) byCategory.set(component.category, { record, component })
    }
  }
  return [...byCategory.values()]
}

export const WARRANTY_CATEGORY_LABEL: Record<WarrantyComponentCategory, string> = {
  springs: 'Springs', rollers: 'Rollers', cables: 'Cables', drums: 'Drums', bearings: 'Bearings',
  hinges: 'Hinges', tube: 'Tube', strut: 'Strut', door: 'Door', opener: 'Opener', other: 'Other',
}

/** The office editor's working shape for one component (detail + manual create). */
export interface WarrantyComponentDraft {
  key: string
  category: WarrantyComponentCategory
  label: string
  catalogId?: string
  equipmentId?: string
  mode: 'months' | 'lifetime' | 'none' | 'manufacturer'
  /** Used when mode is 'months'. */
  months: number
  superseded: boolean
  notes?: string
}

export function componentToDraft(c: WarrantyComponent): WarrantyComponentDraft {
  return {
    key: c.key,
    category: c.category,
    label: c.label,
    ...(c.catalogId ? { catalogId: c.catalogId } : {}),
    ...(c.equipmentId ? { equipmentId: c.equipmentId } : {}),
    mode: c.coverage === 'none' ? 'none' : c.coverage === 'manufacturer' ? 'manufacturer' : c.lifetime || c.termMonths === null ? 'lifetime' : 'months',
    months: c.termMonths ?? 24,
    superseded: !!c.supersededAt,
    ...(c.notes ? { notes: c.notes } : {}),
  }
}

/** Turn an edited draft back into a component, recomputing its expiry from the record's start date. */
export function draftToComponent(d: WarrantyComponentDraft, startDate: string, existing?: WarrantyComponent): WarrantyComponent {
  const base: WarrantyComponent = {
    key: d.key,
    category: d.category,
    label: d.label,
    ...(d.catalogId ? { catalogId: d.catalogId } : {}),
    ...(d.equipmentId ? { equipmentId: d.equipmentId } : {}),
    ...(d.notes ? { notes: d.notes } : {}),
    ...(d.superseded ? { supersededAt: existing?.supersededAt ?? startDate, ...(existing?.supersededByJobId ? { supersededByJobId: existing.supersededByJobId } : {}) } : {}),
    termMonths: 0,
    lifetime: false,
    expiresAt: null,
    coverage: 'covered',
  }
  if (d.mode === 'none') return { ...base, coverage: 'none' }
  if (d.mode === 'manufacturer') return { ...base, coverage: 'manufacturer', termMonths: null }
  if (d.mode === 'lifetime') return { ...base, coverage: 'covered', termMonths: null, lifetime: true, expiresAt: null }
  return retimeComponent(base, Math.max(0, Math.round(d.months || 0)), startDate)
}
