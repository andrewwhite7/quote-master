import type { CatalogItem } from '../types'

export type HcpPricebookKind = 'services' | 'materials'

/** A SquatchFlow pricebook item plus the HCP-only fields we keep for later use. */
export interface HcpPricebookItem extends CatalogItem {
  kind: HcpPricebookKind
  taxable: boolean
  hcpId?: string
  sku?: string
}

export interface HcpPricebookResult {
  items: HcpPricebookItem[]
  warnings: string[]
}

type Field = 'name' | 'description' | 'category' | 'price' | 'cost' | 'taxable' | 'hcpId' | 'sku' | 'unit'

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const ALIASES: Record<string, Field> = {
  'name': 'name', 'service name': 'name', 'material name': 'name', 'item name': 'name',
  'service': 'name', 'material': 'name', 'item': 'name',
  'description': 'description',
  'category': 'category', 'service category': 'category', 'material category': 'category',
  'price': 'price', 'unit price': 'price', 'service price': 'price', 'material price': 'price',
  'cost': 'cost', 'unit cost': 'cost', 'service cost': 'cost', 'material cost': 'cost',
  'taxable': 'taxable', 'is taxable': 'taxable', 'tax': 'taxable',
  'id': 'hcpId', 'hcp id': 'hcpId', 'service id': 'hcpId', 'material id': 'hcpId', 'item id': 'hcpId',
  'sku': 'sku', 'part number': 'sku', 'part no': 'sku', 'part': 'sku', 'item number': 'sku',
  'unit': 'unit', 'unit of measure': 'unit', 'uom': 'unit',
}

/** Parse CSV text (quoted fields, escaped quotes, CRLF, embedded newlines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
    } else if (c === '"') inQuotes = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(field); field = ''
      rows.push(row); row = []
    } else field += c
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows.filter(r => r.some(f => f.trim() !== ''))
}

/**
 * Parse a money string like "$1,234.50", "(5.00)" or "-3" to dollars without
 * float drift (works in integer cents). Amounts with more than 2 decimals are
 * rounded half-up to the cent (`rounded` is true). Returns null if it isn't a valid amount.
 */
export function parseMoneyDetailed(raw: string): { value: number, rounded: boolean } | null {
  let s = raw.trim()
  if (!s) return null
  let negative = false
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim() }
  s = s.replace(/^\$\s*/, '')
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1).trim().replace(/^\$\s*/, '') }
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?$/.exec(s)
  if (!m || (m[1] === undefined && m[2] === undefined)) return null
  const dollars = Number((m[1] ?? '0').replace(/,/g, ''))
  const decimals = m[2] ?? ''
  const rounded = decimals.length > 2
  let cents = Number(decimals.slice(0, 2).padEnd(2, '0'))
  if (rounded && Number(decimals[2]) >= 5) cents++
  const total = dollars * 100 + cents
  if (!Number.isSafeInteger(total)) return null
  return { value: (negative ? -total : total) / 100, rounded }
}

export function parseMoney(raw: string): number | null {
  return parseMoneyDetailed(raw)?.value ?? null
}

function parseTaxable(raw: string): boolean | null {
  const v = raw.trim().toLowerCase()
  if (['yes', 'y', 'true', '1', 'taxable', 'x'].includes(v)) return true
  if (['no', 'n', 'false', '0', 'non-taxable', 'nontaxable', 'not taxable', ''].includes(v)) return false
  return null
}

function detectKind(headers: string[]): HcpPricebookKind {
  const joined = headers.map(norm)
  if (joined.some(h => h.includes('material') || h.includes('sku') || h.includes('part') || h === 'unit cost')) return 'materials'
  return 'services'
}

export function parseHcpPricebook(csvText: string): HcpPricebookResult {
  const warnings: string[] = []
  const rows = parseCsv(csvText ?? '')
  if (rows.length === 0) return { items: [], warnings: ['The file is empty.'] }

  const headers = (rows[0] ?? []).map(h => h.trim())
  const kind = detectKind(headers)
  const cols: Partial<Record<Field, number>> = {}
  const unknown: string[] = []
  headers.forEach((h, i) => {
    const f = ALIASES[norm(h)]
    if (f && cols[f] === undefined) cols[f] = i
    else if (h) unknown.push(h)
  })
  if (unknown.length) warnings.push(`Ignored unknown columns: ${unknown.join(', ')}.`)
  if (cols.name === undefined) {
    warnings.push('No name column found; nothing was imported.')
    return { items: [], warnings }
  }
  if (cols.price === undefined) {
    warnings.push('No price column found; prices were not found, so nothing was imported.')
    return { items: [], warnings }
  }

  const items: HcpPricebookItem[] = []
  const cell = (r: string[], f: Field) => (cols[f] === undefined ? '' : (r[cols[f]!] ?? '').trim())

  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2
    const name = cell(r, 'name')
    if (!name) { warnings.push(`Row ${line}: missing name, skipped.`); return }

    const rawPrice = cell(r, 'price')
    if (!rawPrice) {
      warnings.push(`Row ${line} (${name}): no price, row skipped.`)
      return
    }
    const p = parseMoneyDetailed(rawPrice)
    if (p === null) {
      warnings.push(`Row ${line} (${name}): invalid price "${rawPrice}", row skipped.`)
      return
    }
    const price = p.value
    if (p.rounded) warnings.push(`Row ${line} (${name}): price "${rawPrice}" rounded to ${price.toFixed(2)}.`)
    if (price < 0) warnings.push(`Row ${line} (${name}): negative price "${rawPrice}".`)
    let cost: number | undefined
    const rawCost = cell(r, 'cost')
    if (rawCost) {
      const c = parseMoneyDetailed(rawCost)
      if (c === null) warnings.push(`Row ${line} (${name}): invalid cost "${rawCost}", ignored.`)
      else {
        cost = c.value
        if (cost < 0) warnings.push(`Row ${line} (${name}): negative cost "${rawCost}".`)
        if (c.rounded) warnings.push(`Row ${line} (${name}): cost "${rawCost}" rounded to ${cost.toFixed(2)}.`)
      }
    }
    const rawTax = cell(r, 'taxable')
    let taxable = parseTaxable(rawTax)
    if (taxable === null) {
      warnings.push(`Row ${line} (${name}): unrecognized taxable value "${rawTax}", treated as not taxable.`)
      taxable = false
    }

    const item: HcpPricebookItem = {
      id: `hcp-${kind}-${globalThis.crypto.randomUUID()}`,
      kind,
      category: cell(r, 'category') || (kind === 'services' ? 'Services' : 'Materials'),
      name,
      price,
      taxable,
    }
    const description = cell(r, 'description')
    if (description) item.description = description
    if (cost !== undefined) item.cost = cost
    const unit = cell(r, 'unit')
    if (unit) item.unit = unit
    const hcpId = cell(r, 'hcpId')
    if (hcpId) item.hcpId = hcpId
    const sku = cell(r, 'sku')
    if (sku) item.sku = sku
    items.push(item)
  })
  return { items, warnings }
}
