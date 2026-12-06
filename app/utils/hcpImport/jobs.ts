import type { HcpCustomer } from './customers'

export interface HcpJobWarning {
  row: number
  code: string
  message: string
}

export interface HcpJob {
  row: number
  imported: true
  externalId: string
  customer: Pick<HcpCustomer, 'externalId' | 'name'>
  status: string
  scheduledAt: string | null
  employees: string[]
  tags: string[]
  description: string
  invoice: {
    imported: true
    number: string
    lineItems: { name: string, amountCents: number }[]
    lineItemsRaw: string
    paymentHistoryRaw: string
    subtotalCents: number | null
    materialsCents: number | null
    taxCents: number | null
    discountCents: number | null
    totalCents: number | null
    paidCents: number | null
    dueCents: number | null
  }
}

function csvRows(text: string): { rows: string[][], malformed: boolean } {
  const rows: string[][] = []
  let row: string[] = [], field = '', quoted = false, closedQuote = false, malformed = false
  const source = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quoted) {
      if (c === '"') {
        if (source[i + 1] === '"') { field += '"'; i++ } else { quoted = false; closedQuote = true }
      } else field += c
    } else if (c === '"') {
      if (field || closedQuote) malformed = true
      quoted = true
    } else if (c === ',' || c === '\n' || c === '\r') {
      row.push(field); field = ''; closedQuote = false
      if (c !== ',') {
        rows.push(row); row = []
        if (c === '\r' && source[i + 1] === '\n') i++
      }
    } else {
      if (closedQuote && !/\s/.test(c)) malformed = true
      field += c
    }
  }
  if (quoted) malformed = true
  if (field || row.length || closedQuote) { row.push(field); rows.push(row) }
  return { rows, malformed }
}

function money(raw: string): number | null {
  const value = raw.trim()
  if (!value) return null
  const match = /^(?:(-)?\$?|\(\$?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(\))?$/.exec(value)
  if (!match || (value.startsWith('(') !== Boolean(match[4]))) return null
  const cents = BigInt(match[2]!.replace(/,/g, '')) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'))
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(cents) * (match[1] || match[4] ? -1 : 1)
}

const chicago = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function localDate(raw: string): { iso: string | null, ambiguous: boolean } {
  const match = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}))(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i.exec(raw.trim())
  if (!match) return { iso: null, ambiguous: false }
  const year = Number(match[1] ?? match[6]), month = Number(match[2] ?? match[4]), day = Number(match[3] ?? match[5])
  let hour = Number(match[7] ?? 0)
  const minute = Number(match[8] ?? 0), second = Number(match[9] ?? 0)
  if (match[10]) {
    if (hour < 1 || hour > 12) return { iso: null, ambiguous: false }
    hour = hour % 12 + (match[10].toUpperCase() === 'PM' ? 12 : 0)
  }
  if (year < 100 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return { iso: null, ambiguous: false }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  const d = new Date(wall)
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return { iso: null, ambiguous: false }
  const candidates = [5, 6].map(offset => wall + offset * 3600000).filter(timestamp => {
    const parts = Object.fromEntries(chicago.formatToParts(timestamp).map(p => [p.type, p.value]))
    return Number(parts.year) === year && Number(parts.month) === month && Number(parts.day) === day &&
      Number(parts.hour) === hour && Number(parts.minute) === minute && Number(parts.second) === second
  })
  return { iso: candidates.length === 1 ? new Date(candidates[0]!).toISOString() : null, ambiguous: candidates.length > 1 }
}

const key = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
const list = (s: string) => s.split(/[,;\n]/).map(v => v.trim()).filter(Boolean)

/** Parse a historical jobs report without performing any import or side effects. */
export function parseHcpJobs(text: string): { jobs: HcpJob[], warnings: HcpJobWarning[] } {
  const jobs: HcpJob[] = [], warnings: HcpJobWarning[] = []
  const { rows, malformed } = csvRows(text)
  if (malformed) return { jobs, warnings: [{ row: 1, code: 'invalid-csv', message: 'Malformed CSV; no rows imported.' }] }
  if (!rows.length || !rows[0]!.some(v => v.trim())) return { jobs, warnings }
  const headers = rows[0]!.map(key)
  const get = (row: string[], ...names: string[]) => {
    for (const name of names) {
      const index = headers.indexOf(key(name))
      if (index >= 0 && row[index]?.trim()) return row[index]!.trim()
    }
    return ''
  }
  if (!headers.some(h => ['invoice', 'invoicenumber', 'jobid', 'hcpid', 'customer', 'customerid', 'firstname'].includes(h))) {
    return { jobs, warnings: [{ row: 1, code: 'invalid-header', message: 'No recognizable jobs report columns.' }] }
  }
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]!
    if (r.every(v => !v.trim())) continue
    const row = i + 1
    const warn = (code: string, message: string) => warnings.push({ row, code, message: `Row ${row}: ${message}` })
    const readMoney = (label: string, ...names: string[]) => {
      const raw = get(r, ...names), value = money(raw)
      if (raw && value === null) warn('invalid-money', `Invalid ${label}.`)
      return value
    }
    const date = get(r, 'Scheduled Date', 'Job Scheduled Date', 'Date', 'Scheduled At', 'Start Time')
    const scheduled = date ? localDate(date) : { iso: null, ambiguous: false }
    if (date && !scheduled.iso) warn('invalid-date', scheduled.ambiguous ? 'Ambiguous Chicago scheduled time.' : 'Invalid or nonexistent Chicago scheduled time.')
    const rawLines = get(r, 'Line Items')
    const lineItems: HcpJob['invoice']['lineItems'] = []
    let linesComplete = Boolean(rawLines)
    if (rawLines) {
      for (const line of rawLines.split(/\r?\n/).map(v => v.trim()).filter(Boolean)) {
        const match = /^(.*?)\s*:\s*(.+)$/.exec(line)
        const amount = match ? money(match[2]!) : null
        if (!match || !match[1]!.trim() || amount === null) { linesComplete = false; continue }
        lineItems.push({ name: match[1]!.trim(), amountCents: amount })
      }
      if (!linesComplete || !lineItems.length) warn('unparsed-line-items', 'Some line items could not be parsed; the original text was retained.')
    }
    const subtotalCents = readMoney('subtotal', 'Subtotal')
    const materialsCents = readMoney('materials', 'Materials')
    const taxCents = readMoney('tax', 'Tax', 'Tax Amount')
    const discountCents = readMoney('discount', 'Discount')
    const totalCents = readMoney('total', 'Amount', 'Invoice Total', 'Total')
    const paidCents = readMoney('paid amount', 'Paid Amount', 'Amount Paid', 'Payments')
    const dueCents = readMoney('amount due', 'Due', 'Amount Due', 'Balance')
    const paymentHistoryRaw = get(r, 'Payment History')
    if (paymentHistoryRaw) warn('unparsed-payments', 'Payment history was retained as text; individual payments require review.')
    if (linesComplete && lineItems.length && totalCents !== null) {
      const sum = lineItems.reduce((a, item) => a + BigInt(item.amountCents), 0n)
      if ((taxCents !== null || !get(r, 'Tax', 'Tax Amount')) && (discountCents !== null || !get(r, 'Discount')) && (materialsCents !== null || !get(r, 'Materials'))) {
        const computed = sum + BigInt(materialsCents ?? 0) + BigInt(taxCents ?? 0) - BigInt(discountCents ?? 0)
        if (computed !== BigInt(totalCents)) warn('total-mismatch', 'Line items plus tax less discount do not match the invoice total.')
      }
    }
    const first = get(r, 'First Name'), last = get(r, 'Last Name')
    jobs.push({
      row, imported: true, externalId: get(r, 'HCP ID', 'Job ID'),
      customer: { externalId: get(r, 'Customer ID', 'HCP Customer ID'), name: get(r, 'Customer', 'Customer Name') || [first, last].filter(Boolean).join(' ') },
      status: get(r, 'Job Status', 'Status'), scheduledAt: scheduled.iso,
      employees: list(get(r, 'Employee', 'Employees', 'Assigned Employees')), tags: list(get(r, 'Job Tags', 'Tags')),
      description: get(r, 'Description', 'Job Description'),
      invoice: { imported: true, number: get(r, 'Invoice', 'Invoice Number'), lineItems, lineItemsRaw: rawLines,
        paymentHistoryRaw, subtotalCents, materialsCents, taxCents, discountCents, totalCents, paidCents, dueCents },
    })
  }
  return { jobs, warnings }
}
