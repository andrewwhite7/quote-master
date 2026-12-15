import type { SavedCustomer } from '../types'

/** One address from the export. `billing` mirrors HCP's "Billing?" column. */
export interface HcpAddress {
  line1: string
  line2: string
  city: string
  state: string
  postalCode: string
  billing: boolean
  notes: string
  /** One-line form, e.g. "12 Fake St, Apt 2, Springfield, OR 97477". */
  text: string
}

/**
 * A customer ready to become a SavedCustomer (the caller adds `id` and
 * `createdAt`). `address` is the primary one-line address (billing first
 * only if it is the only one; otherwise the first non-billing address).
 */
export interface HcpCustomer extends Omit<SavedCustomer, 'id' | 'createdAt'> {
  /** HCP customer ID, kept for de-duping re-imports. */
  externalId: string
  company: string
  jobTitle: string
  workPhone: string
  tags: string[]
  addresses: HcpAddress[]
  /** 1-based CSV record number (header = 1) this came from. */
  row: number
}

export interface HcpImportWarning {
  row: number
  code: 'empty-row' | 'duplicate-id' | 'duplicate-name-phone' | 'no-header'
  message: string
}

export interface HcpCustomersResult {
  customers: HcpCustomer[]
  unknownColumns?: string[]
  warnings: HcpImportWarning[]
}

/** RFC 4180-style CSV parser: quotes, embedded commas/newlines, "" escapes, BOM, CRLF/LF/CR. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let i = 0
  const endRow = () => { row.push(field); field = ''; rows.push(row); row = [] }
  while (i < src.length) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue }
        quoted = false
      } else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\r') { if (src[i + 1] === '\n') i++; endRow() }
    else if (ch === '\n') endRow()
    else field += ch
    i++
  }
  if (field !== '' || row.length) endRow()
  return rows
}

const key = (s: string) => s.replace(/^﻿/, '').toLowerCase().replace(/[^a-z0-9]+/g, '')
const clean = (s: string | undefined) => (s ?? '').trim()

/** 10 digits (or 11 with a leading 1) -> "(555) 123-4567"; anything else is kept trimmed. */
export function normalizePhone(raw: string): string {
  const t = clean(raw)
  let d = t.replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1)
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`
  return t
}

const truthy = (s: string) => /^(y|yes|true|1|x|billing)$/i.test(clean(s))

const oneLine = (a: Omit<HcpAddress, 'text'>) => {
  const stateZip = [a.state, a.postalCode].filter(Boolean).join(' ')
  return [a.line1, a.line2, a.city, stateZip].filter(Boolean).join(', ')
}

/**
 * Parse the text of a Housecall Pro customers export. Pure: no I/O.
 * Headers match case- and whitespace-insensitively; missing columns are fine.
 */
export function parseHcpCustomers(text: string): HcpCustomersResult {
  const customers: HcpCustomer[] = []
  const warnings: HcpImportWarning[] = []
  const rows = parseCsv(text)
  if (!rows.length || !rows[0]!.some((h) => clean(h))) {
    if (clean(text)) warnings.push({ row: 1, code: 'no-header', message: 'No header row found.' })
    return { customers, warnings }
  }

  // Column lookup: plain keys -> first index; address keys -> index per set (1, 2, 3…).
  // Address columns are "Street Line 1", "City", … for set 1 and "<name>_2", "<name>_3"
  // for later sets (an optional "Address_2 " prefix is also accepted). The first plain
  // "Notes" is the customer's; a second plain "Notes" is address 1's.
  const plain = new Map<string, number>()
  const sets = new Map<number, Map<string, number>>()
  const addrCols = /^(?:address[\s_]*(\d+)[\s_-]*)?(streetline[12]|city|state|postalcode|zipcode|zip|billing|notes)(?:_(\d+))?$/
  rows[0]!.forEach((h, idx) => {
    const norm = h.trim().toLowerCase().replace(/\?/g, '').replace(/[\s-]+/g, '')
    const m = addrCols.exec(norm)
    if (!m) { const k = key(h); if (k && !plain.has(k)) plain.set(k, idx); return }
    const base = m[2]!
    const n = Number(m[1] ?? m[3] ?? 1)
    const explicit = m[1] !== undefined || m[3] !== undefined
    if (base === 'notes' && !explicit && !plain.has('notes')) { plain.set('notes', idx); return }
    const set = sets.get(n) ?? new Map<string, number>()
    const col = base === 'notes' ? 'addressnotes' : base === 'zip' || base === 'zipcode' ? 'postalcode' : base
    if (!set.has(col)) set.set(col, idx)
    sets.set(n, set)
  })

  const get = (r: string[], k: string) => { const i = plain.get(k); return i === undefined ? '' : clean(r[i]) }
  const seenIds = new Map<string, number>()
  const seenNamePhone = new Map<string, number>()

  for (let ri = 1; ri < rows.length; ri++) {
    const r = rows[ri]!
    const rowNo = ri + 1
    if (r.every((c) => !clean(c))) continue // blank line
    const first = get(r, 'firstname'), last = get(r, 'lastname')
    const name = [first, last].filter(Boolean).join(' ')
    const phone = normalizePhone(get(r, 'mobilenumber') || get(r, 'mobile') || get(r, 'phone'))
    const workPhone = normalizePhone(get(r, 'worknumber'))
    const email = get(r, 'email')
    if (!name && !phone && !email) {
      warnings.push({ row: rowNo, code: 'empty-row', message: `Row ${rowNo} skipped: no name, phone or email.` })
      continue
    }

    const addresses: HcpAddress[] = []
    for (const n of [...sets.keys()].sort((a, b) => a - b)) {
      const s = sets.get(n)!
      const g = (k: string) => { const i = s.get(k); return i === undefined ? '' : clean(r[i]) }
      const a = {
        line1: g('streetline1'), line2: g('streetline2'), city: g('city'), state: g('state'),
        postalCode: g('postalcode'),
        billing: truthy(g('billing')), notes: g('addressnotes'),
      }
      if (!a.line1 && !a.line2 && !a.city && !a.state && !a.postalCode) continue
      addresses.push({ ...a, text: oneLine(a) })
    }
    const primary = addresses.find((a) => !a.billing) ?? addresses[0]

    const externalId = get(r, 'id')
    const c: HcpCustomer = {
      name: name || get(r, 'company') || email || phone,
      phone, email,
      address: primary?.text ?? '',
      notes: get(r, 'notes'),
      externalId,
      company: get(r, 'company'),
      jobTitle: get(r, 'jobtitle'),
      workPhone,
      tags: get(r, 'tags').split(/[,;]/).map((t) => t.trim()).filter(Boolean),
      addresses,
      row: rowNo,
    }

    if (externalId) {
      const prev = seenIds.get(externalId)
      if (prev !== undefined) warnings.push({ row: rowNo, code: 'duplicate-id', message: `Row ${rowNo} repeats HCP ID ${externalId} (first seen on row ${prev}).` })
      else seenIds.set(externalId, rowNo)
    }
    const pd = phone.replace(/\D/g, '')
    if (name && pd) {
      const k = `${name.toLowerCase().replace(/\s+/g, ' ')}|${pd.slice(-10)}`
      const prev = seenNamePhone.get(k)
      if (prev !== undefined) warnings.push({ row: rowNo, code: 'duplicate-name-phone', message: `Row ${rowNo} has the same name and phone as row ${prev}.` })
      else seenNamePhone.set(k, rowNo)
    }
    customers.push(c)
  }
  const known = new Set(['firstname', 'lastname', 'mobilenumber', 'mobile', 'phone', 'worknumber',
    'email', 'id', 'notes', 'company', 'jobtitle', 'tags'])
  const unknownColumns = [...plain.keys()].filter(k => !known.has(k)).map(k => rows[0]![plain.get(k)!]!)
  return unknownColumns.length ? { customers, warnings, unknownColumns } : { customers, warnings }
}
