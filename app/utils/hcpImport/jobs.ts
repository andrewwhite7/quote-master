import { normalizePhone, parseCsv } from './customers'

/**
 * A completed Housecall Pro job, ready for the `import_hcp_jobs` RPC.
 * Money is integer cents. Dates are local calendar days (YYYY-MM-DD).
 */
export interface HcpJob {
  /** Stable key for de-duping re-imports: `id:<job #>` or `cdt:<customer>|<day>|<cents>`. */
  dedupeKey: string
  /** HCP job number, when the export has one. */
  externalId: string
  invoiceNumber: string
  customer: {
    externalId: string
    name: string
    email: string
    phone: string
    address: string
  }
  /** Job description, line-item text and notes (where warranty details live), in that order. */
  description: string
  /** The notes column on its own. */
  notes: string
  /** Line-item descriptions, text only (no per-line prices). */
  lineItems: string[]
  totalCents: number
  /** Day the work was done. */
  completedDate: string
  /** 1-based CSV record number (header = 1). */
  row: number
}

export interface HcpJobWarning {
  row: number
  code: 'no-header' | 'no-columns' | 'empty-row' | 'not-completed' | 'bad-total' | 'no-total' | 'no-date' | 'no-customer' | 'duplicate-job'
  message: string
}

export interface HcpJobsResult {
  jobs: HcpJob[]
  /** Rows left out because the job is open, scheduled or canceled. */
  skippedOpen: number
  unknownColumns?: string[]
  warnings: HcpJobWarning[]
}

const key = (s: string) => s.replace(/^﻿/, '').toLowerCase().replace(/[^a-z0-9]+/g, '')
const clean = (s: string | undefined) => (s ?? '').trim()

/**
 * "$1,234.50", "1234.5", "(12.00)", "-$3" -> integer cents. Digits only, no
 * floating point. Returns null for blank or unreadable text.
 */
export function parseCents(raw: string): number | null {
  let t = clean(raw)
  if (!t) return null
  let negative = false
  if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1) }
  t = t.replace(/\s/g, '').replace(/^\$/, '')
  if (t.startsWith('-')) { negative = !negative; t = t.slice(1).replace(/^\$/, '') }
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$|^\.\d{1,2}$/.test(t)) return null
  const [whole = '', frac = ''] = t.replace(/,/g, '').split('.')
  const cents = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0') || '0')
  if (!Number.isSafeInteger(cents)) return null
  return negative ? -cents : cents
}

const pad = (n: number) => String(n).padStart(2, '0')

/** ISO (2026-03-04), US (3/4/2026, 3/4/26) with an optional time -> YYYY-MM-DD, or '' if not a real date. */
export function parseDay(raw: string): string {
  const t = clean(raw)
  let y: number, m: number, d: number
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/.exec(t)
  if (hit) { y = +hit[1]!; m = +hit[2]!; d = +hit[3]! } else {
    hit = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:$|[\s,])/.exec(t)
    if (!hit) return ''
    m = +hit[1]!; d = +hit[2]!; y = +hit[3]!
    if (hit[3]!.length === 2) y += 2000
  }
  const real = new Date(Date.UTC(y, m - 1, d))
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return ''
  return `${y}-${pad(m)}-${pad(d)}`
}

const ALIASES: Record<string, string[]> = {
  jobNumber: ['jobnumber', 'jobno', 'jobnum', 'job', 'jobid', 'hcpid', 'hcjob'],
  invoice: ['invoicenumber', 'invoiceno', 'invoice', 'invoiceid'],
  customerId: ['customerid', 'customernumber'],
  customerName: ['customername', 'customer', 'name', 'displayname'],
  firstName: ['firstname', 'customerfirstname'],
  lastName: ['lastname', 'customerlastname'],
  email: ['email', 'customeremail', 'emailaddress', 'emails'],
  phone: ['mobilenumber', 'mobile', 'mobilephone', 'phone', 'customerphone', 'phonenumber', 'customermobilenumber', 'cellphone'],
  homePhone: ['homenumber', 'homephone', 'customerhomenumber'],
  workPhone: ['worknumber', 'workphone', 'customerworknumber'],
  address: ['address', 'jobaddress', 'serviceaddress', 'streetline1', 'street'],
  city: ['city'],
  state: ['state'],
  zip: ['postalcode', 'zipcode', 'zip', 'zipcode'],
  description: ['jobdescription', 'description', 'jobname', 'servicename', 'service'],
  lineItems: ['lineitems', 'lineitem', 'jobitems', 'items', 'services', 'servicesperformed'],
  notes: ['jobnotes', 'notes', 'privatenotes', 'jobprivatenotes', 'internalnotes', 'warranty', 'warrantynotes'],
  status: ['jobstatus', 'status', 'workstatus', 'invoicestatus', 'paymentstatus'],
  total: ['total', 'jobtotal', 'totalamount', 'invoicetotal', 'amount', 'grandtotal', 'jobamount', 'jobrevenue', 'invoiceamount'],
  completed: ['completeddate', 'completedat', 'jobcompleteddate', 'datecompleted', 'completed', 'completiondate', 'finished', 'finisheddate'],
  scheduled: ['scheduleddate', 'scheduledstart', 'jobscheduleddate', 'scheduled', 'servicedate', 'date'],
}

type Kind = 'completed' | 'cancelled' | 'open'

/** Completed (or paid) jobs only. Anything canceled, scheduled or in progress is not history. */
function classify(status: string, hasCompletedDate: boolean): Kind {
  const s = status.toLowerCase()
  if (/cancel|declin|lost/.test(s)) return 'cancelled'
  if (/incomplete|not\s+complete|in\s*progress|scheduled|open|dispatch|on\s+my\s+way|needs|estimate|prospect/.test(s)) return 'open'
  if (/un\s*paid|not\s+paid/.test(s)) return hasCompletedDate ? 'completed' : 'open'
  if (/complete|paid|done|finish|closed|invoiced/.test(s)) return 'completed'
  return !s && hasCompletedDate ? 'completed' : 'open'
}

const splitItems = (s: string) => s.split(/\r?\n|;/).map((x) => x.trim()).filter(Boolean)

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Parse the text of a Housecall Pro Jobs export. Pure: no I/O.
 * Headers match case- and whitespace-insensitively; missing columns are fine.
 * Only completed jobs come back; open and canceled rows are counted in
 * `skippedOpen` so the preview can say so.
 */
export function parseHcpJobs(text: string): HcpJobsResult {
  const jobs: HcpJob[] = []
  const warnings: HcpJobWarning[] = []
  let skippedOpen = 0
  const rows = parseCsv(text)
  if (!rows.length || !rows[0]!.some((h) => clean(h))) {
    if (clean(text)) warnings.push({ row: 1, code: 'no-header', message: 'No header row found.' })
    return { jobs, skippedOpen, warnings }
  }

  const byKey = new Map<string, number>()
  rows[0]!.forEach((h, i) => { const k = key(h); if (k && !byKey.has(k)) byKey.set(k, i) })
  const col = new Map<string, number>()
  const used = new Set<number>()
  for (const [field, names] of Object.entries(ALIASES)) {
    const hit = names.find((n) => byKey.has(n))
    if (hit !== undefined) { const i = byKey.get(hit)!; col.set(field, i); used.add(i) }
  }
  if (!col.has('total') && !col.has('status') && !col.has('completed')) {
    warnings.push({ row: 1, code: 'no-columns', message: 'This does not look like a Housecall Pro Jobs export. Expected Total, Status or Completed Date columns.' })
    return { jobs, skippedOpen, warnings }
  }
  const get = (r: string[], f: string) => { const i = col.get(f); return i === undefined ? '' : clean(r[i]) }
  const firstFilled = (r: string[], fields: string[]) => {
    for (const f of fields) { const v = get(r, f); if (v) return v }
    return ''
  }

  const seen = new Map<string, number>()
  for (let ri = 1; ri < rows.length; ri++) {
    const r = rows[ri]!
    const rowNo = ri + 1
    if (r.every((c) => !clean(c))) continue

    const name = get(r, 'customerName') || [get(r, 'firstName'), get(r, 'lastName')].filter(Boolean).join(' ')
    const completedDate = parseDay(get(r, 'completed'))
    const kind = classify(get(r, 'status'), !!completedDate)
    if (kind !== 'completed') {
      skippedOpen++
      warnings.push({ row: rowNo, code: 'not-completed', message: `Row ${rowNo} skipped: job is ${kind === 'cancelled' ? 'canceled' : 'not completed'}.` })
      continue
    }
    const day = completedDate || parseDay(get(r, 'scheduled'))
    if (!day) {
      warnings.push({ row: rowNo, code: 'no-date', message: `Row ${rowNo} skipped: no completed or scheduled date.` })
      continue
    }
    const phone = normalizePhone(firstFilled(r, ['phone', 'homePhone', 'workPhone']))
    const email = get(r, 'email')
    const customerId = get(r, 'customerId')
    if (!name && !email && !phone && !customerId) {
      warnings.push({ row: rowNo, code: 'no-customer', message: `Row ${rowNo} skipped: no customer name, email, phone or ID.` })
      continue
    }

    const rawTotal = get(r, 'total')
    let totalCents = parseCents(rawTotal)
    if (totalCents === null) {
      if (rawTotal) {
        warnings.push({ row: rowNo, code: 'bad-total', message: `Row ${rowNo} skipped: could not read the total "${rawTotal}".` })
        continue
      }
      totalCents = 0
      warnings.push({ row: rowNo, code: 'no-total', message: `Row ${rowNo} has no total; imported as $0.00.` })
    }

    const lineItems = splitItems(get(r, 'lineItems'))
    const notes = get(r, 'notes')
    const desc = get(r, 'description')
    const description = [desc, lineItems.length ? lineItems.join('\n') : '', notes ? `Notes: ${notes}` : '']
      .filter(Boolean).join('\n\n')

    const externalId = get(r, 'jobNumber')
    const label = name || email || phone || customerId
    const dedupeKey = externalId ? `id:${externalId}` : `cdt:${norm(label)}|${day}|${totalCents}`
    const prev = seen.get(dedupeKey)
    if (prev !== undefined) {
      warnings.push({ row: rowNo, code: 'duplicate-job', message: `Row ${rowNo} repeats row ${prev} and was skipped.` })
      continue
    }
    seen.set(dedupeKey, rowNo)

    const stateZip = [get(r, 'state'), get(r, 'zip')].filter(Boolean).join(' ')
    const address = [get(r, 'address'), get(r, 'city'), stateZip].filter(Boolean).join(', ')
    jobs.push({
      dedupeKey, externalId, invoiceNumber: get(r, 'invoice'),
      customer: { externalId: customerId, name: label, email, phone, address },
      description, notes, lineItems, totalCents, completedDate: day, row: rowNo,
    })
  }

  const unknownColumns = rows[0]!.filter((h, i) => clean(h) && !used.has(i)).map(clean)
  return unknownColumns.length ? { jobs, skippedOpen, warnings, unknownColumns } : { jobs, skippedOpen, warnings }
}
