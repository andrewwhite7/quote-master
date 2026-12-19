import {
  listTuneUps,
  missingTuneUpTable,
  tuneUpEnabled,
  tuneUpIntervalMonths,
  type TuneUpJob,
  type TuneUpMark,
  type TuneUpRow,
  type TuneUpSettings,
  type TuneUpWarranty,
} from '../../app/utils/tuneUp'
import { adminClient } from './team'

const PAGE = 1000
const PAGE_CAP = 20000

interface ReadError { code?: string, message?: string }
interface PageResult<T> { data: T[] | null, error: ReadError | null }

type TuneUpDb = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => TuneUpQuery
    }
  }
}

interface TuneUpQuery {
  eq: (column: string, value: unknown) => TuneUpQuery
  range: (from: number, to: number) => Promise<PageResult<unknown>>
  maybeSingle: () => Promise<{ data: unknown, error: ReadError | null }>
  then: Promise<{ data: unknown, error: ReadError | null }>['then']
}

async function eachPage<T>(read: (from: number, to: number) => Promise<PageResult<T>>, fail: string): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; from < PAGE_CAP; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1)
    if (error) throw createError({ statusCode: 500, statusMessage: fail })
    const batch = Array.isArray(data) ? data : []
    rows.push(...batch)
    if (batch.length < PAGE) return rows
  }
  throw createError({ statusCode: 500, statusMessage: fail })
}

function asJob(row: unknown): TuneUpJob | null {
  if (!row || typeof row !== 'object') return null
  const rec = row as { id?: string, data?: unknown }
  const data = rec.data && typeof rec.data === 'object' ? rec.data as Record<string, unknown> : null
  if (!data || typeof rec.id !== 'string') return null
  const customer = data.customer && typeof data.customer === 'object' ? data.customer as TuneUpJob['customer'] : undefined
  return {
    id: rec.id,
    status: typeof data.status === 'string' ? data.status : '',
    completedAt: typeof data.completedAt === 'string' ? data.completedAt : undefined,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
    customerId: typeof data.customerId === 'string' ? data.customerId : undefined,
    customer,
    serviceAddress: typeof data.serviceAddress === 'string' ? data.serviceAddress : '',
    description: typeof data.description === 'string' ? data.description : '',
    items: Array.isArray(data.items) ? data.items as TuneUpJob['items'] : [],
  }
}

function asWarranty(row: unknown): TuneUpWarranty | null {
  if (!row || typeof row !== 'object') return null
  const rec = row as { id?: string, data?: unknown }
  const data = rec.data && typeof rec.data === 'object' ? rec.data as Record<string, unknown> : null
  if (!data || typeof rec.id !== 'string') return null
  const customer = data.customer && typeof data.customer === 'object' ? data.customer as TuneUpWarranty['customer'] : undefined
  return {
    id: rec.id,
    customerId: typeof data.customerId === 'string' ? data.customerId : undefined,
    customer,
    serviceAddress: typeof data.serviceAddress === 'string' ? data.serviceAddress : '',
    startDate: typeof data.startDate === 'string' ? data.startDate : '',
    jobId: typeof data.jobId === 'string' ? data.jobId : undefined,
    optionName: typeof data.optionName === 'string' ? data.optionName : undefined,
    voidedAt: typeof data.voidedAt === 'string' ? data.voidedAt : undefined,
    components: Array.isArray(data.components) ? data.components as TuneUpWarranty['components'] : [],
  }
}

export async function loadTuneUpList(orgId: string, today?: string): Promise<{
  enabled: boolean
  intervalMonths: number
  rows: TuneUpRow[]
  marksReady: boolean
}> {
  const db = adminClient() as unknown as TuneUpDb
  const { data: org, error: orgError } = await db.from('organizations').select('settings').eq('id', orgId).maybeSingle()
  if (orgError) throw createError({ statusCode: 500, statusMessage: 'Could not load the tune-up list' })
  const settings = ((org as { settings?: TuneUpSettings } | null)?.settings ?? {}) as TuneUpSettings
  const enabled = tuneUpEnabled(settings)
  const intervalMonths = tuneUpIntervalMonths(settings)
  if (!enabled) return { enabled, intervalMonths, rows: [], marksReady: true }

  const [jobRows, warrantyRows] = await Promise.all([
    eachPage(
      (from, to) => db.from('jobs').select('id, data').eq('org_id', orgId).eq('deleted', false).range(from, to) as Promise<PageResult<unknown>>,
      'Could not load the tune-up list',
    ),
    eachPage(
      (from, to) => db.from('warranties').select('id, data').eq('org_id', orgId).eq('deleted', false).range(from, to) as Promise<PageResult<unknown>>,
      'Could not load the tune-up list',
    ),
  ])

  const marksRead = await db.from('tune_up_marks').select('id, status, cycle_key').eq('org_id', orgId)
  let marks: TuneUpMark[] = []
  let marksReady = true
  if (marksRead.error && missingTuneUpTable(marksRead.error)) {
    marksReady = false
  } else if (marksRead.error) {
    throw createError({ statusCode: 500, statusMessage: 'Could not load the tune-up list' })
  } else {
    const markRows = Array.isArray(marksRead.data) ? marksRead.data : []
    marks = markRows.flatMap((row) => {
      if (!row || typeof row !== 'object') return []
      const rec = row as { id?: unknown, status?: unknown, cycle_key?: unknown }
      const id = typeof rec.id === 'string' ? rec.id : ''
      const status = rec.status
      const cycleKey = typeof rec.cycle_key === 'string' ? rec.cycle_key : ''
      if (!id || (status !== 'contacted' && status !== 'booked' && status !== 'skip') || !cycleKey) return []
      return [{ id, status, cycleKey }]
    })
  }

  const rows = listTuneUps({
    jobs: jobRows.map(asJob).filter((row): row is TuneUpJob => !!row),
    warranties: warrantyRows.map(asWarranty).filter((row): row is TuneUpWarranty => !!row),
    marks,
    settings,
    today,
  })
  return { enabled, intervalMonths, rows, marksReady }
}

export async function saveTuneUpMark(opts: {
  orgId: string
  userId: string
  rowId: string
  status: TuneUpMark['status']
  cycleKey: string
  customerId: string
}): Promise<void> {
  const db = adminClient()
  const { error } = await db.from('tune_up_marks').upsert({
    org_id: opts.orgId,
    id: opts.rowId,
    customer_id: opts.customerId || null,
    status: opts.status,
    cycle_key: opts.cycleKey,
    marked_at: new Date().toISOString(),
    marked_by: opts.userId,
  }, { onConflict: 'org_id,id' })
  if (error && missingTuneUpTable(error)) {
    throw createError({ statusCode: 503, statusMessage: 'Tune-up marks are not available until the database update is applied.' })
  }
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not save that mark' })
}
