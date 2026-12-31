import type { CatalogItem } from '../types'

export type HcpPricebookKind = 'services' | 'materials'

/** A SquatchFlow pricebook item plus the HCP-only fields we keep for later use. */
export interface HcpPricebookItem extends CatalogItem {
  kind: HcpPricebookKind
  taxable: boolean
  hcpId?: string
  sku?: string
  /** Integer cents from the file. The import stores this value and never rounds it. */
  priceCents: number
  costCents?: number
}

export interface HcpPricebookResult {
  items: HcpPricebookItem[]
  warnings: string[]
  /** Header cells that did not map to a price book field. Shown in the preview. */
  unknownColumns: string[]
  /** Data rows left out of `items` (bad price, missing name, extra price decimals). */
  skipped: number
}

type Field = 'name' | 'description' | 'category' | 'subcategory' | 'price' | 'cost' | 'taxable' | 'hcpId' | 'sku' | 'unit'

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const ALIASES: Record<string, Field> = {
  'name': 'name', 'service name': 'name', 'material name': 'name', 'item name': 'name',
  'service': 'name', 'material': 'name', 'item': 'name',
  'description': 'description',
  'category': 'category', 'service category': 'category', 'material category': 'category',
  'subcategory': 'subcategory', 'subcategory 1': 'subcategory', 'sub category': 'subcategory', 'sub category 1': 'subcategory',
  'price': 'price', 'unit price': 'price', 'service price': 'price', 'material price': 'price',
  'cost': 'cost', 'unit cost': 'cost', 'service cost': 'cost', 'material cost': 'cost',
  'taxable': 'taxable', 'is taxable': 'taxable', 'tax': 'taxable',
  'id': 'hcpId', 'hcp id': 'hcpId', 'service id': 'hcpId', 'material id': 'hcpId', 'item id': 'hcpId',
  'uuid': 'hcpId', 'service uuid': 'hcpId', 'material uuid': 'hcpId', 'item uuid': 'hcpId',
  'sku': 'sku', 'part number': 'sku', 'part no': 'sku', 'part': 'sku', 'item number': 'sku', 'task code': 'sku',
  'unit': 'unit', 'unit of measure': 'unit', 'uom': 'unit',
}

/** Real HCP export columns that we recognize and leave unused, so they are not listed as unmapped. */
const KNOWN_UNUSED = new Set([
  'industry', 'industry uuid', 'online booking enabled', 'material mark up enabled',
  'material markup enabled', 'tax code', 'image', 'images',
])

/** Parse CSV text (quoted fields, escaped quotes, CRLF, embedded newlines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const src = text.replace(/^\uFEFF/, '').replace(/^\uFEFF/, '')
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
export function parseMoneyDetailed(raw: string): { value: number, cents: number, rounded: boolean } | null {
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
  const signed = negative ? -total : total
  return { value: signed / 100, cents: signed, rounded }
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
  if (rows.length === 0) return { items: [], warnings: ['The file is empty.'], unknownColumns: [], skipped: 0 }

  const headers = (rows[0] ?? []).map(h => h.trim())
  const kind = detectKind(headers)
  const cols: Partial<Record<Field, number>> = {}
  const unknown: string[] = []
  headers.forEach((h, i) => {
    const n = norm(h)
    const f = ALIASES[n]
    if (f && cols[f] === undefined) cols[f] = i
    else if (h && !KNOWN_UNUSED.has(n)) unknown.push(h)
  })
  if (unknown.length) warnings.push(`Ignored unknown columns: ${unknown.join(', ')}.`)
  if (cols.name === undefined) {
    warnings.push('No name column found; nothing was imported.')
    return { items: [], warnings, unknownColumns: unknown, skipped: 0 }
  }
  if (cols.price === undefined) {
    warnings.push('No price column found; prices were not found, so nothing was imported.')
    return { items: [], warnings, unknownColumns: unknown, skipped: 0 }
  }

  const items: HcpPricebookItem[] = []
  let skipped = 0
  const cell = (r: string[], f: Field) => (cols[f] === undefined ? '' : (r[cols[f]!] ?? '').trim())

  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2
    const name = cell(r, 'name')
    if (!name) { warnings.push(`Row ${line}: missing name, skipped.`); skipped++; return }

    const rawPrice = cell(r, 'price')
    if (!rawPrice) {
      warnings.push(`Row ${line} (${name}): no price, row skipped.`)
      skipped++
      return
    }
    const p = parseMoneyDetailed(rawPrice)
    if (p === null) {
      warnings.push(`Row ${line} (${name}): invalid price "${rawPrice}", row skipped.`)
      skipped++
      return
    }
    // A third decimal would have to be rounded to fit a cent. Skip the row
    // instead of changing the price.
    if (p.rounded) {
      warnings.push(`Row ${line} (${name}): price "${rawPrice}" has more than 2 decimal places, so the row was skipped.`)
      skipped++
      return
    }
    const price = p.value
    if (price < 0) warnings.push(`Row ${line} (${name}): negative price "${rawPrice}".`)
    let cost: number | undefined
    let costCents: number | undefined
    const rawCost = cell(r, 'cost')
    if (rawCost) {
      const c = parseMoneyDetailed(rawCost)
      if (c === null) warnings.push(`Row ${line} (${name}): invalid cost "${rawCost}", ignored.`)
      else if (c.rounded) warnings.push(`Row ${line} (${name}): cost "${rawCost}" has more than 2 decimal places, so the cost was not imported.`)
      else {
        cost = c.value
        costCents = c.cents
        if (cost < 0) warnings.push(`Row ${line} (${name}): negative cost "${rawCost}".`)
      }
    }
    const rawTax = cell(r, 'taxable')
    let taxable = parseTaxable(rawTax)
    if (taxable === null) {
      warnings.push(`Row ${line} (${name}): unrecognized taxable value "${rawTax}", treated as not taxable.`)
      taxable = false
    }

    const categoryName = cell(r, 'category')
    const subcategory = cell(r, 'subcategory')
    const item: HcpPricebookItem = {
      id: `hcp-${kind}-${globalThis.crypto.randomUUID()}`,
      kind,
      category: [categoryName, subcategory].filter(Boolean).join(' / ') || (kind === 'services' ? 'Services' : 'Materials'),
      name,
      price,
      priceCents: p.cents,
      taxable,
    }
    const description = cell(r, 'description')
    if (description) item.description = description
    if (cost !== undefined) item.cost = cost
    if (costCents !== undefined) item.costCents = costCents
    const unit = cell(r, 'unit')
    if (unit) item.unit = unit
    const hcpId = cell(r, 'hcpId')
    if (hcpId) item.hcpId = hcpId
    const sku = cell(r, 'sku')
    if (sku) item.sku = sku
    items.push(item)
  })
  return { items, warnings, unknownColumns: unknown, skipped }
}
