// The warranty register's brain: which coverage a job sold, and what is
// still covered today. Pure functions only — the store (useStore.ts) owns
// state; everything here is unit-tested in tests/unit/warranty.test.ts.
//
// Terms come from the company's OWN data — the term stated on the sold
// line, the sold option's structured terms, or the pricebook item's stated
// term (structured, or its warranty text parsed) — never from option names
// and never from template feature bullets (prose lies: the High-Cycle
// bullets mention parts that option doesn't include). A line with no
// stated term anywhere gets NO coverage: the register is a promise to the
// customer and may only record what was sold.

import type { CatalogItem, Job, LineItem, Quote, QuoteOption, WarrantyComponent, WarrantyComponentCategory, WarrantyOptionTerms, WarrantyRecord } from './types'
import type { WarrantyStatusKey } from './status'
import { dayKey, fromDayKey } from './jobs'
import { DEFAULT_TIME_ZONE, isIanaTimeZone } from '../../shared/utils/customerNotifications'
import { digits } from './customers'
import { jobHasCustomer } from './jobCustomer'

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

/**
 * The sold option's structured terms (company data on the option itself).
 * Name-keyed term tables are gone: two companies can sell an option with
 * the same name on completely different terms.
 */
export function termsForOption(option?: QuoteOption): WarrantyOptionTerms | undefined {
  return option?.warrantyTerms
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
export function componentStatus(
  c: WarrantyComponent,
  today = dayKey(),
  record?: Pick<WarrantyRecord, 'voidedAt'> | null,
): WarrantyStatusKey {
  const on = today || dayKey()
  if (record?.voidedAt) return 'voided'
  if (c.supersededAt) return 'superseded'
  if (c.coverage === 'none') return 'none'
  if (c.coverage === 'manufacturer') return 'manufacturer'
  if (c.lifetime || c.termMonths === null || !c.expiresAt) return 'lifetime'
  if (on > c.expiresAt) return 'expired'
  return daysBetween(on, c.expiresAt) <= 90 ? 'expiring' : 'covered'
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

export type WarrantyJobSource = 'none' | 'live' | 'deleted' | 'hidden'

/**
 * Whether the job behind a warranty is live, known deleted, or simply not
 * visible. Owners and admins see every job, so a missing job is deleted.
 * A tech only sees assigned jobs: a missing job is hidden unless a loaded
 * row or a server check says it was deleted.
 */
export function warrantyJobSource(input: {
  jobId?: string
  jobPresent: boolean
  jobDeleted?: boolean
  seesAllJobs: boolean
}): WarrantyJobSource {
  if (!input.jobId) return 'none'
  if (input.jobPresent && !input.jobDeleted) return 'live'
  if (input.jobDeleted || input.seesAllJobs) return 'deleted'
  return 'hidden'
}

/** Deleted-job copy. Hidden jobs get no notice, and techs are never told to void. */
export function warrantyJobNotice(source: WarrantyJobSource, voided: boolean, canVoid: boolean): string {
  if (source !== 'deleted') return ''
  if (voided) return 'The job this record came from was deleted. This warranty is voided, so the parts are not covered.'
  if (canVoid) return 'The job this record came from was deleted. The coverage still stands unless you void it.'
  return 'The job this record came from was deleted. The coverage still stands.'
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

  type Term = { found: boolean, months: number | null }
  const NOT_FOUND: Term = { found: false, months: 0 }

  /** The sold option's structured term for a part family, with inheritance. */
  const optionTermFor = (category: WarrantyComponentCategory): Term => {
    if (!terms) return NOT_FOUND
    // null is a STATED term (lifetime); only undefined means "not stated".
    const fam = category === 'springs' ? terms.springs
      : category === 'rollers' ? (terms.rollers !== undefined ? terms.rollers : terms.parts)
        : terms.parts
    if (fam !== undefined) return { found: true, months: fam }
    // Springs-only option (no parts term stated either way): add-on parts
    // inherit the springs term (Andrew, Dec 4 2026). An explicit parts
    // term — even 0 — stops inheritance.
    if (terms.parts === undefined && terms.springs !== undefined) return { found: true, months: terms.springs }
    return NOT_FOUND
  }

  /**
   * What term was actually sold for this line. An explicit option term wins:
   * lines copy `warrantyMonths` from the pricebook, and that copy must not
   * override the terms set on the quote option (#617). After that: the
   * line's own term, the pricebook item's structured term, the item's
   * warranty text, and the option's free-text warranty. Nothing stated
   * anywhere → not found, and the component is recorded with NO coverage.
   */
  const resolveTerm = (line: LineItem, category: WarrantyComponentCategory): Term => {
    const fromOption = optionTermFor(category)
    if (fromOption.found) return fromOption
    if (line.warrantyMonths !== undefined) return { found: true, months: line.warrantyMonths }
    const item = line.catalogId ? input.catalog.find((c) => c.id === line.catalogId) : undefined
    if (item && item.warrantyMonths !== undefined) return { found: true, months: item.warrantyMonths }
    const fromItemText = parseWarrantyText(item?.warranty)
    if (fromItemText) return { found: true, months: fromItemText.months }
    const fromOptionText = parseWarrantyText(input.option?.warranty)
    if (fromOptionText) return { found: true, months: fromOptionText.months }
    return NOT_FOUND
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
        label: (line.name || '').trim() || WARRANTY_CATEGORY_LABEL[category],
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
        const term = resolveTerm(line, category)
        if (!term.found) {
          // No term was stated on the line, the option or the pricebook
          // item. The register records the part as NOT covered rather than
          // inventing a promise; the office can correct the record.
          component = { ...base, termMonths: 0, lifetime: false, expiresAt: null, coverage: 'none', notes: 'No warranty term stated — verify' }
        } else if (term.months === 0 || (term.months !== null && term.months < 0)) {
          // Explicitly sold with no warranty. A negative term is not coverage.
          component = {
            ...base, termMonths: 0, lifetime: false, expiresAt: null, coverage: 'none',
            ...(term.months !== null && term.months < 0 ? { notes: 'No warranty term stated — verify' } : {}),
          }
        } else {
          component = {
            ...base,
            termMonths: term.months,
            lifetime: term.months === null,
            expiresAt: expiryFor(input.startDate, term.months),
            coverage: 'covered',
          }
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

export interface WarrantyBackfillPlan {
  /** The records list with any new records added (same reference when none were). */
  records: WarrantyRecord[]
  /** Records this pass created. */
  created: WarrantyRecord[]
  /**
   * One-time completion-date stamps for pre-feature jobs (jobId →
   * completedAt to write). A job that already has a record is never
   * stamped, and a job that already has completedAt is never re-stamped —
   * so planning again over the applied result always yields zero writes.
   */
  stamps: Array<{ jobId: string, completedAt: string }>
}

/**
 * Plan the load-time backfill for jobs completed before the register
 * existed (or on another device): which records to create and which jobs
 * need their one-time completion stamp. PURE — inputs are never mutated,
 * so the pass can run after every sync without churning: the first pass
 * writes each stamp and record exactly once, and every later pass plans
 * nothing. (The previous shape stamped dates inside the generation call
 * itself, so the fixup pass kept rewriting old jobs and every device
 * re-uploaded them — the same pattern as the stale-overwrite sync bug.)
 */
export function planWarrantyBackfill(
  jobs: Job[],
  records: WarrantyRecord[],
  quoteForJob: (job: Job) => Quote | undefined,
  catalog: CatalogItem[],
  nowIso: string,
  /** Record ids the server refused. Not rebuilt until the job changes. */
  skipIds?: ReadonlySet<string>,
  timeZone = DEFAULT_TIME_ZONE,
): WarrantyBackfillPlan {
  let next = records
  const created: WarrantyRecord[] = []
  const stamps: WarrantyBackfillPlan['stamps'] = []
  for (const job of jobs) {
    if (job.status !== 'completed' && job.status !== 'invoiced' && job.status !== 'paid') continue
    if (!jobHasCustomer(job)) continue
    if (skipIds?.has(warrantyIdForJob(job.id))) continue
    if (next.some((r) => r.id === warrantyIdForJob(job.id))) continue
    // Jobs finished before completedAt existed keep their last-edit date
    // as the best available completion date; the office can correct it.
    const effective = job.completedAt ? job : { ...job, completedAt: job.updatedAt }
    if (!job.completedAt) stamps.push({ jobId: job.id, completedAt: job.updatedAt })
    const res = ensureWarrantyRecord(next, effective, quoteForJob(effective), catalog, nowIso, skipIds, timeZone)
    if (res.created) { next = res.records; created.push(res.record!) }
  }
  return { records: next, created, stamps }
}

/**
 * The store's post-sync reconcile pass, as a pure-ish function over the state
 * slices it touches (stamps completion dates, replaces `warranties` when the
 * plan created records). `skipIds` is Sync.refusedWarrantyIds().
 */
export function reconcileWarrantyState(
  s: { jobs: Job[], warranties: WarrantyRecord[], quotes: Quote[], catalog: CatalogItem[], settings?: { timeZone?: string } },
  nowIso: string,
  skipIds?: ReadonlySet<string>,
) {
  const plan = planWarrantyBackfill(
    s.jobs, s.warranties,
    (j) => (j.quoteId ? s.quotes.find((q) => q.id === j.quoteId) : undefined),
    s.catalog, nowIso, skipIds, s.settings?.timeZone,
  )
  for (const stamp of plan.stamps) {
    const j = s.jobs.find((x) => x.id === stamp.jobId)
    if (j && !j.completedAt) j.completedAt = stamp.completedAt
  }
  if (plan.created.length) s.warranties = plan.records
  return plan
}

/**
 * Build the record for a job (not yet stored). Undefined when the job
 * installed nothing warrantable (e.g. a diagnostic-only visit) — the
 * register holds no empty records.
 */
/** Calendar day of an instant in the company time zone, not the device zone. */
export function warrantyDayKey(iso: string, timeZone = DEFAULT_TIME_ZONE): string {
  const zone = isIanaTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
  return parts
}

export function buildWarrantyRecord(job: Job, quote: Quote | undefined, catalog: CatalogItem[], nowIso: string, timeZone = DEFAULT_TIME_ZONE): WarrantyRecord | undefined {
  const option = soldOption(job, quote)
  const startDate = warrantyDayKey(job.completedAt ?? job.updatedAt, timeZone)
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
 * Mark components on an older record replaced by a newer one. Same rule as
 * `warranty_with_supersede` in the warranty migration: a component is
 * superseded when the new record has one of the same category on the same
 * equipment, the older component names an equipment, and it isn't already
 * superseded. Returns the same record when nothing matches. Does not touch
 * voided or deleted records — callers skip those.
 */
export function supersedeComponents(existing: WarrantyRecord, incoming: WarrantyRecord): WarrantyRecord {
  if (!incoming.startDate) return existing
  let changed = false
  const components = existing.components.map((c) => {
    if (c.supersededAt || !c.equipmentId) return c
    const replaced = incoming.components.some((n) => n.category === c.category && n.equipmentId === c.equipmentId)
    if (!replaced) return c
    changed = true
    return { ...c, supersededAt: incoming.startDate, ...(incoming.jobId ? { supersededByJobId: incoming.jobId } : {}) }
  })
  return changed ? { ...existing, components } : existing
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
  /** Record ids the server refused. Not created again until the job changes. */
  skipIds?: ReadonlySet<string>,
  timeZone = DEFAULT_TIME_ZONE,
): { records: WarrantyRecord[], record?: WarrantyRecord, created: boolean } {
  const id = warrantyIdForJob(job.id)
  const existing = records.find((r) => r.id === id)
  if (existing) return { records, record: existing, created: false }
  if (skipIds?.has(id)) return { records, created: false }
  const record = buildWarrantyRecord(job, quote, catalog, nowIso, timeZone)
  if (!record) return { records, created: false }
  const next = records.map((r) => {
    if (r.voidedAt) return r
    const superseded = supersedeComponents(r, record)
    return superseded === r ? r : { ...superseded, updatedAt: nowIso }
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
  /** Used when mode is 'months'. The editor keeps the typed text, including "-5". */
  months: number | string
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
  const months = Math.round(Number(d.months))
  return retimeComponent(base, months, startDate)
}
