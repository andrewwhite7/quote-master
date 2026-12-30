import { summitId } from '../../utils/summit'
import {
  factsFromStoredQuotes,
  isReportMonth,
  monthKey,
  safeTimeZone,
  summarizeReports,
  toReportFacts,
  validDaysOf,
} from '../../../app/utils/reportMetrics'
import {
  jobsFromStored,
  memberNamesFromStored,
  quoteClosersFromStored,
  quoteCreatorsFromStored,
  summarizeTechScoreboard,
} from '../../../app/utils/techScoreboard'
import {
  costInvoicesFromStored,
  costJobsFromStored,
  costQuotesFromStored,
  summarizeMonthMoney,
} from '../../../app/utils/grossProfit'
import { adminClient, requireOffice } from '../../utils/team'

// Owner and admin only. The company is the caller's membership, not a client id.
// GET ?month=YYYY-MM&tz=America/Chicago&orgId=<must match the caller, if sent>
const PAGE = 1000
const PAGE_CAP = 20000

interface ReadError { code?: string, message?: string }
interface PageResult<T> { data: T[] | null, error: ReadError | null }

function missingFunction(error: ReadError | null): boolean {
  if (!error) return false
  if (error.code === 'PGRST202') return true
  const message = error.message ?? ''
  return /report_quote_facts/i.test(message) && /schema cache|could not find the function/i.test(message)
}

async function eachPage<T>(read: (from: number, to: number) => Promise<PageResult<T>>): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; from < PAGE_CAP; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1)
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not load reports' })
    const batch = Array.isArray(data) ? data : []
    rows.push(...batch)
    if (batch.length < PAGE) return rows
  }
  throw createError({ statusCode: 500, statusMessage: 'Could not load reports' })
}

// Loose shape for the paging loop. The real client is the server admin client.
type ReportDb = {
  rpc: (fn: string, args: { p_org: string }) => { range: (from: number, to: number) => Promise<PageResult<unknown>> }
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => QuoteQuery
    }
  }
}

interface QuoteQuery {
  eq: (column: string, value: unknown) => QuoteQuery
  in: (column: string, value: unknown[]) => QuoteQuery
  range: (from: number, to: number) => Promise<PageResult<unknown>>
  maybeSingle: () => Promise<{ data: unknown, error: ReadError | null }>
}

async function loadFacts(db: ReportDb, orgId: string) {
  const first = await db.rpc('report_quote_facts', { p_org: orgId }).range(0, PAGE - 1)
  if (first.error && missingFunction(first.error)) {
    const [quotes, events, links] = await Promise.all([
      eachPage((from, to) => db.from('quotes').select('id, status, deleted, data').eq('org_id', orgId).eq('deleted', false).range(from, to)),
      eachPage((from, to) => db.from('quote_events').select('quote_id, type, at').eq('org_id', orgId).in('type', ['sent', 'emailed']).range(from, to)),
      eachPage((from, to) => db.from('quote_links').select('quote_id, expires_at').eq('org_id', orgId).range(from, to)),
    ])
    return factsFromStoredQuotes(quotes, events, links)
  }
  if (first.error) throw createError({ statusCode: 500, statusMessage: 'Could not load reports' })
  const rows = Array.isArray(first.data) ? [...first.data] : []
  for (let from = PAGE; rows.length >= from && from < PAGE_CAP; from += PAGE) {
    const page = await db.rpc('report_quote_facts', { p_org: orgId }).range(from, from + PAGE - 1)
    if (page.error) throw createError({ statusCode: 500, statusMessage: 'Could not load reports' })
    const batch = Array.isArray(page.data) ? page.data : []
    rows.push(...batch)
    if (batch.length < PAGE) break
  }
  if (rows.length >= PAGE_CAP) throw createError({ statusCode: 500, statusMessage: 'Could not load reports' })
  return toReportFacts(rows)
}

async function loadScoreboardSources(db: ReportDb, orgId: string) {
  const [jobs, quotes, members, invoices] = await Promise.all([
    eachPage((from, to) => db.from('jobs').select('id, deleted, data').eq('org_id', orgId).eq('deleted', false).range(from, to)),
    eachPage((from, to) => db.from('quotes').select('id, created_by, deleted, data').eq('org_id', orgId).eq('deleted', false).range(from, to)),
    eachPage((from, to) => db.from('members').select('user_id, display_name').eq('org_id', orgId).range(from, to)),
    eachPage((from, to) => db.from('invoices').select('id, deleted, data').eq('org_id', orgId).eq('deleted', false).range(from, to)),
  ])
  return {
    jobs: jobsFromStored(jobs),
    costJobs: costJobsFromStored(jobs),
    costQuotes: costQuotesFromStored(quotes),
    invoices: costInvoicesFromStored(invoices),
    creators: quoteCreatorsFromStored(quotes),
    closers: quoteClosersFromStored(quotes),
    members: memberNamesFromStored(members),
  }
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const office = await requireOffice(event)
  const query = getQuery(event)
  const timeZone = safeTimeZone(query.tz)
  const now = new Date()
  const requested = typeof query.month === 'string' ? query.month : ''
  const month = requested || monthKey(now.toISOString(), timeZone) || ''
  if (!isReportMonth(month, now, timeZone)) {
    throw createError({ statusCode: 400, statusMessage: 'Pick a month from the last 12 months' })
  }

  const db = adminClient() as unknown as ReportDb
  const facts = await loadFacts(db, office.orgId)
  const { data: org, error: orgError } = await db.from('organizations').select('settings, qa_sandbox').eq('id', office.orgId).maybeSingle()
  if (orgError) throw createError({ statusCode: 500, statusMessage: 'Could not load reports' })
  const company = org as { qa_sandbox?: boolean, settings?: { summitHistory?: unknown } } | null
  // Only the dedicated QA fixture has prior-month history outside live work.
  if (office.orgId === summitId && company?.qa_sandbox === true) {
    facts.push(...toReportFacts(company.settings?.summitHistory))
  }
  const validDays = validDaysOf(company?.settings)
  const summary = summarizeReports({ facts, month, timeZone, validDays, now })
  const sources = await loadScoreboardSources(db, office.orgId)
  summary.techs = summarizeTechScoreboard({
    facts,
    jobs: sources.jobs,
    creators: sources.creators,
    closers: sources.closers,
    members: sources.members,
    month,
    timeZone,
  })
  const money = summarizeMonthMoney({
    jobs: sources.costJobs,
    quotes: sources.costQuotes,
    invoices: sources.invoices,
    month,
    timeZone,
  })
  summary.jobsDone = money.jobsDone
  summary.paidRevenue = money.paidRevenue
  summary.partsCost = money.partsCost
  summary.grossProfit = money.grossProfit
  summary.jobsWithCost = money.jobsWithCost
  summary.jobsForCost = money.jobsForCost
  return summary
})
