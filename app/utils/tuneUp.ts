// Due for a tune-up (#438). Pure: jobs, warranty records, and office marks in;
// the owner list out. Nothing here sends email or writes the database.
//
// A past customer is due when either:
// - their last completed job (or, with no completed job, the warranty start)
//   is at least one month before the company interval (default 12 → 11 months), or
// - a live warranty component ends within the next 30 days.
// A later completed job starts a new cycle. Contacted / booked / skip hides
// the row only while that cycle key is unchanged.

import { digits } from './customers'
import { dayKey, fromDayKey, isValidDay } from './jobs'
import { addMonthsDayKey } from './warranty'

export const TUNE_UP_DEFAULT_MONTHS = 12
export const TUNE_UP_LEAD_MONTHS = 1
export const TUNE_UP_WARRANTY_SOON_DAYS = 30
export const TUNE_UP_STATUSES = ['contacted', 'booked', 'skip'] as const

export type TuneUpStatus = (typeof TUNE_UP_STATUSES)[number]
export type TuneUpReason = 'interval' | 'warranty'

export interface TuneUpSettings {
  tuneUpList?: boolean
  tuneUpIntervalMonths?: number
}

export interface TuneUpCustomer {
  name?: string
  phone?: string
  email?: string
  address?: string
}

export interface TuneUpJob {
  id: string
  status?: string
  completedAt?: string
  updatedAt?: string
  customerId?: string
  customer?: TuneUpCustomer
  serviceAddress?: string
  description?: string
  items?: Array<{ name?: string } | null>
}

export interface TuneUpWarranty {
  id: string
  customerId?: string
  customer?: TuneUpCustomer
  serviceAddress?: string
  startDate?: string
  jobId?: string
  optionName?: string
  voidedAt?: string
  components?: Array<{
    label?: string
    expiresAt?: string | null
    coverage?: string
    supersededAt?: string
    lifetime?: boolean
  } | null>
}

export interface TuneUpMark {
  id: string
  status: TuneUpStatus
  cycleKey: string
}

export interface TuneUpRow {
  id: string
  customerId: string
  name: string
  phone: string
  email: string
  address: string
  lastJobId: string
  lastJobLabel: string
  lastJobDate: string
  workDone: string
  reasons: TuneUpReason[]
  warrantyEndsOn: string
  cycleKey: string
}

const DONE = new Set(['completed', 'invoiced', 'paid'])

export function tuneUpEnabled(settings: TuneUpSettings | null | undefined): boolean {
  return settings?.tuneUpList !== false
}

export function tuneUpIntervalMonths(settings: TuneUpSettings | null | undefined): number {
  const raw = settings?.tuneUpIntervalMonths
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN
  if (!Number.isFinite(n)) return TUNE_UP_DEFAULT_MONTHS
  return Math.min(36, Math.max(1, Math.round(n)))
}

export function isTuneUpStatus(value: unknown): value is TuneUpStatus {
  return value === 'contacted' || value === 'booked' || value === 'skip'
}

export function dayFromStamp(value: unknown): string {
  if (typeof value !== 'string' || value.length < 10) return ''
  const day = value.slice(0, 10)
  return isValidDay(day) ? day : ''
}

export function addDaysDayKey(key: string, days: number): string {
  const d = fromDayKey(key)
  d.setDate(d.getDate() + days)
  return dayKey(d)
}

export function tuneUpRowId(input: {
  customerId?: string
  phone?: string
  name?: string
  address?: string
}): string {
  const customerId = (input.customerId || '').trim()
  if (customerId) return `c:${customerId}`.slice(0, 200)
  const phone = digits(input.phone || '')
  if (phone.length >= 7) return `p:${phone}`
  const name = (input.name || '').trim().toLowerCase().replace(/\s+/g, ' ')
  const address = (input.address || '').trim().toLowerCase().replace(/\s+/g, ' ')
  return `n:${name}|${address}`.slice(0, 200)
}

export function workDoneLabel(job: TuneUpJob | null | undefined, warranty?: TuneUpWarranty | null): string {
  const description = (job?.description || '').trim()
  if (description) return description
  const names = (job?.items ?? [])
    .map((item) => (item && typeof item.name === 'string' ? item.name.trim() : ''))
    .filter(Boolean)
  if (names.length) return names.join(', ')
  const option = (warranty?.optionName || '').trim()
  if (option) return option
  const labels = (warranty?.components ?? [])
    .map((c) => (c && typeof c.label === 'string' ? c.label.trim() : ''))
    .filter(Boolean)
  return labels.join(', ')
}

function personFrom(job?: TuneUpJob | null, warranty?: TuneUpWarranty | null) {
  const customer = job?.customer ?? warranty?.customer ?? {}
  const address = (job?.serviceAddress || warranty?.serviceAddress || customer.address || '').trim()
  return {
    customerId: (job?.customerId || warranty?.customerId || '').trim(),
    name: (customer.name || '').trim(),
    phone: (customer.phone || '').trim(),
    email: (customer.email || '').trim(),
    address,
  }
}

function jobDay(job: TuneUpJob): string {
  return dayFromStamp(job.completedAt) || dayFromStamp(job.updatedAt)
}

function warrantyEndSoon(record: TuneUpWarranty, today: string, until: string): string {
  if (record.voidedAt) return ''
  let soonest = ''
  for (const component of record.components ?? []) {
    if (!component || component.supersededAt) continue
    if (component.coverage && component.coverage !== 'covered') continue
    if (component.lifetime) continue
    const expires = typeof component.expiresAt === 'string' ? component.expiresAt.slice(0, 10) : ''
    if (!isValidDay(expires)) continue
    if (expires < today || expires > until) continue
    soonest = !soonest || expires < soonest ? expires : soonest
  }
  return soonest
}

function intervalDue(anchor: string, intervalMonths: number, today: string): boolean {
  if (!anchor) return false
  const lead = Math.max(0, intervalMonths - TUNE_UP_LEAD_MONTHS)
  return today >= addMonthsDayKey(anchor, lead)
}

interface Bucket {
  id: string
  customerId: string
  name: string
  phone: string
  email: string
  address: string
  lastJob: TuneUpJob | null
  lastJobDate: string
  warranty: TuneUpWarranty | null
  warrantyStart: string
  warrantyEndsOn: string
}

function takeBucket(map: Map<string, Bucket>, id: string, person: ReturnType<typeof personFrom>): Bucket {
  const existing = map.get(id)
  if (existing) {
    if (!existing.name && person.name) existing.name = person.name
    if (!existing.phone && person.phone) existing.phone = person.phone
    if (!existing.email && person.email) existing.email = person.email
    if (!existing.address && person.address) existing.address = person.address
    if (!existing.customerId && person.customerId) existing.customerId = person.customerId
    return existing
  }
  const created: Bucket = {
    id,
    customerId: person.customerId,
    name: person.name,
    phone: person.phone,
    email: person.email,
    address: person.address,
    lastJob: null,
    lastJobDate: '',
    warranty: null,
    warrantyStart: '',
    warrantyEndsOn: '',
  }
  map.set(id, created)
  return created
}

export function listTuneUps(input: {
  jobs: TuneUpJob[]
  warranties: TuneUpWarranty[]
  marks?: TuneUpMark[]
  settings?: TuneUpSettings | null
  today?: string
}): TuneUpRow[] {
  if (!tuneUpEnabled(input.settings)) return []
  const today = input.today && isValidDay(input.today) ? input.today : dayKey()
  const interval = tuneUpIntervalMonths(input.settings)
  const until = addDaysDayKey(today, TUNE_UP_WARRANTY_SOON_DAYS)
  const buckets = new Map<string, Bucket>()

  for (const job of input.jobs) {
    if (!job?.id || !DONE.has(job.status || '')) continue
    const person = personFrom(job)
    const id = tuneUpRowId(person)
    const bucket = takeBucket(buckets, id, person)
    const day = jobDay(job)
    if (!bucket.lastJob || day > bucket.lastJobDate || (day === bucket.lastJobDate && job.id > bucket.lastJob.id)) {
      bucket.lastJob = job
      bucket.lastJobDate = day
      if (person.address) bucket.address = person.address
      if (person.name) bucket.name = person.name
      if (person.phone) bucket.phone = person.phone
      if (person.email) bucket.email = person.email
    }
  }

  for (const warranty of input.warranties) {
    if (!warranty?.id || warranty.voidedAt) continue
    const person = personFrom(null, warranty)
    const id = tuneUpRowId(person)
    const bucket = takeBucket(buckets, id, person)
    const start = dayFromStamp(warranty.startDate)
    if (start && start >= bucket.warrantyStart) {
      bucket.warranty = warranty
      bucket.warrantyStart = start
    }
    const ends = warrantyEndSoon(warranty, today, until)
    if (ends && (!bucket.warrantyEndsOn || ends < bucket.warrantyEndsOn)) bucket.warrantyEndsOn = ends
  }

  const hidden = new Map((input.marks ?? []).map((mark) => [mark.id, mark]))
  const rows: TuneUpRow[] = []
  for (const bucket of buckets.values()) {
    const anchor = bucket.lastJobDate || bucket.warrantyStart
    const reasons: TuneUpReason[] = []
    if (intervalDue(anchor, interval, today)) reasons.push('interval')
    if (bucket.warrantyEndsOn) reasons.push('warranty')
    if (!reasons.length) continue
    const lastJobId = bucket.lastJob?.id || bucket.warranty?.jobId || bucket.warranty?.id || ''
    const cycleKey = `${lastJobId}|${anchor}|${bucket.warrantyEndsOn}`
    const mark = hidden.get(bucket.id)
    if (mark && mark.cycleKey === cycleKey) continue
    rows.push({
      id: bucket.id,
      customerId: bucket.customerId,
      name: bucket.name || 'No name',
      phone: bucket.phone,
      email: bucket.email,
      address: bucket.address,
      lastJobId,
      lastJobLabel: bucket.lastJob
        ? (bucket.lastJob.description || '').trim() || workDoneLabel(bucket.lastJob, bucket.warranty) || 'Completed job'
        : (bucket.warranty?.optionName || '').trim() || 'Warranty start',
      lastJobDate: anchor,
      workDone: workDoneLabel(bucket.lastJob, bucket.warranty),
      reasons,
      warrantyEndsOn: bucket.warrantyEndsOn,
      cycleKey,
    })
  }

  rows.sort((a, b) => a.lastJobDate.localeCompare(b.lastJobDate) || a.name.localeCompare(b.name))
  return rows
}

export function tuneUpReasonLabel(row: Pick<TuneUpRow, 'reasons' | 'warrantyEndsOn' | 'lastJobDate'>): string {
  const bits: string[] = []
  if (row.reasons.includes('interval') && row.lastJobDate) bits.push(`Last visit ${row.lastJobDate}`)
  if (row.reasons.includes('warranty') && row.warrantyEndsOn) bits.push(`Warranty ends ${row.warrantyEndsOn}`)
  return bits.join(' · ')
}

export function tuneUpEmailDraft(row: Pick<TuneUpRow, 'name' | 'workDone' | 'lastJobDate' | 'reasons' | 'warrantyEndsOn'>, company: {
  business: string
  phone?: string
  trade?: unknown
}): { subject: string, text: string } {
  const first = (row.name || '').trim().split(/\s+/)[0] || 'there'
  const business = company.business.trim() || 'us'
  const phone = (company.phone || '').trim()
  const garage = company.trade !== 'other'
  const visit = garage ? 'tune-up' : 'visit'
  const book = phone
    ? `Call ${phone} to book a ${visit}.`
    : `Reply to this email or call the office to book a ${visit}.`
  const work = (row.workDone || '').trim()
  const last = row.lastJobDate ? ` Our last visit was ${row.lastJobDate}${work ? ` (${work})` : ''}.` : ''
  const warranty = row.reasons.includes('warranty') && row.warrantyEndsOn
    ? ` Your warranty coverage ends ${row.warrantyEndsOn}.`
    : ''
  return {
    subject: garage ? `Time for a garage door tune-up from ${business}` : `Time for a visit from ${business}`,
    text: garage
      ? `Hi ${first},\n\nIt's time for a tune-up and safety check.${last}${warranty}\n\n${book}\n\nThanks,\n${business}${phone ? `\n${phone}` : ''}`
      : `Hi ${first},\n\nIt's time for a visit.${last}${warranty}\n\n${book}\n\nThanks,\n${business}${phone ? `\n${phone}` : ''}`,
  }
}

export function techTuneUpRedirect(path: string, role: string | undefined | null): '/' | null {
  if (role !== 'tech') return null
  const pathOnly = path.split('?')[0] ?? path
  if (pathOnly === '/tune-up' || pathOnly.startsWith('/tune-up/')) return '/'
  return null
}

export function missingTuneUpTable(error: { code?: string, message?: string } | null | undefined): boolean {
  if (!error) return false
  if (error.code === '42P01' || error.code === 'PGRST205') return true
  const message = error.message ?? ''
  return /tune_up_marks/i.test(message) && /schema cache|does not exist|could not find/i.test(message)
}
