import {
  isReportMonth,
  monthKey,
  safeTimeZone,
} from '../../../app/utils/reportMetrics'
import {
  myMonthInvoicesFromStored,
  myMonthJobsFromStored,
  summarizeMyMonth,
} from '../../../app/utils/myMonth'
import { stripCostFields } from '../../../app/utils/grossProfit'
import { adminClient, requireMember } from '../../utils/team'

// Tech self-view only. Aggregates this caller's assigned jobs and the
// invoices on those jobs, inside the caller's company. Never returns cost,
// profit, or another person's work.
const PAGE = 1000
const PAGE_CAP = 20000

interface ReadError { code?: string, message?: string }
interface PageResult<T> { data: T[] | null, error: ReadError | null }

async function eachPage<T>(read: (from: number, to: number) => Promise<PageResult<T>>): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; from < PAGE_CAP; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1)
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not load this month' })
    const batch = Array.isArray(data) ? data : []
    rows.push(...batch)
    if (batch.length < PAGE) return rows
  }
  throw createError({ statusCode: 500, statusMessage: 'Could not load this month' })
}

type MonthDb = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => MonthQuery
    }
  }
}

interface MonthQuery {
  eq: (column: string, value: unknown) => MonthQuery
  range: (from: number, to: number) => Promise<PageResult<unknown>>
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const member = await requireMember(event)
  if (member.role !== 'tech') {
    throw createError({ statusCode: 403, statusMessage: 'My month is for technicians' })
  }

  const query = getQuery(event)
  const timeZone = safeTimeZone(query.tz)
  const now = new Date()
  const requested = typeof query.month === 'string' ? query.month : ''
  const month = requested || monthKey(now.toISOString(), timeZone) || ''
  if (!isReportMonth(month, now, timeZone)) {
    throw createError({ statusCode: 400, statusMessage: 'Pick a month from the last 12 months' })
  }

  const db = adminClient() as unknown as MonthDb
  const [jobs, invoices] = await Promise.all([
    eachPage((from, to) => db.from('jobs').select('id, deleted, data').eq('org_id', member.orgId).eq('deleted', false).range(from, to)),
    eachPage((from, to) => db.from('invoices').select('id, deleted, data').eq('org_id', member.orgId).eq('deleted', false).range(from, to)),
  ])

  const summary = summarizeMyMonth({
    jobs: myMonthJobsFromStored(jobs),
    invoices: myMonthInvoicesFromStored(invoices),
    techId: member.user.id,
    month,
    timeZone,
  })
  return stripCostFields(summary)
})
