// Spreadsheet cells for the company export. UTF-8 BOM and CRLF so Excel and
// Google Sheets open the file as a table. Money is dollars with two decimals
// (prices in this app are already dollars, not cents).

const SAFE_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
// Excel and Sheets run a cell that starts with these, including when spaces
// or a tab hide the character. A number we formatted ourselves is not a formula.
const FORMULA = /^[\t\r ]*[=+\-@]/
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

/** One CSV cell. Prefixes formula-like text with a single quote. */
export function csvCell(value: string): string {
  let text = value.replace(/\u0000/g, '')
  if (!SAFE_NUMBER.test(text) && FORMULA.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/** Dollars with two decimals, or blank when the value is not a finite number. */
export function money(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  return Object.is(value, -0) ? '0.00' : value.toFixed(2)
}

/**
 * ISO-8601. A calendar day stays YYYY-MM-DD so a date-only field does not
 * shift across time zones. Anything else that is a real timestamp becomes UTC.
 */
export function isoDate(value: unknown): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text) return ''
  const day = DATE_ONLY.exec(text)
  if (day) {
    const year = Number(day[1])
    const month = Number(day[2])
    const date = Number(day[3])
    const utc = new Date(Date.UTC(year, month - 1, date))
    if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date) return ''
    return text
  }
  if (!/[T ]\d{2}:\d{2}/.test(text)) return ''
  const parsed = Date.parse(text)
  if (Number.isNaN(parsed)) return ''
  return new Date(parsed).toISOString()
}

/** Header plus rows. Always includes the header, a BOM, and CRLF line endings. */
export function csvDocument(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const width = headers.length
  const lines = [headers, ...rows].map((row) => {
    const cells: string[] = []
    for (let i = 0; i < width; i++) cells.push(csvCell(row[i] ?? ''))
    return cells.join(',')
  })
  return `\uFEFF${lines.join('\r\n')}\r\n`
}
