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

export interface HcpPhone {
  kind: 'mobile' | 'home' | 'work' | 'additional' | 'other'
  /** E.164 when the number is a US 10-digit value; otherwise the trimmed raw text. */
  value: string
  raw: string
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
  homePhone: string
  phones: HcpPhone[]
  emails: string[]
  tags: string[]
  addresses: HcpAddress[]
  /** 1-based CSV record number (header = 1) this came from. */
  row: number
}

export interface HcpImportWarning {
  row: number
  code: 'empty-row' | 'duplicate-id' | 'duplicate-name-phone' | 'duplicate-email' | 'duplicate-phone' | 'invalid-phone' | 'no-header'
  message: string
  previewMessage?: string
}

export interface HcpCustomersResult {
  customers: HcpCustomer[]
  unknownColumns?: string[]
  warnings: HcpImportWarning[]
}

/** RFC 4180-style CSV parser: quotes, embedded commas/newlines, "" escapes, BOM, CRLF/LF/CR. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '')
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

export const headerKey = (s: string) => s.replace(/^\uFEFF/, '').toLowerCase().replace(/[^a-z0-9]+/g, '')
const clean = (s: string | undefined) => (s ?? '').trim()

/**
 * US 10-digit numbers (with or without a leading 1) become E.164 `+1XXXXXXXXXX`.
 * Anything that is not a US number is kept trimmed so the original value is never dropped.
 */
export function normalizePhone(raw: string): string {
  const t = clean(raw)
  if (!t) return ''
  let d = t.replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1)
  if (d.length === 10) return `+1${d}`
  return t
}

export function phoneDigits(raw: string): string {
  let d = clean(raw).replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1)
  return d
}

/** A phone needs at least 7 digits. Text such as "not-a-phone" is junk. */
export function isReadablePhone(raw: string): boolean {
  return phoneDigits(raw).length >= 7
}

type PhoneKind = HcpPhone['kind']

const PHONE_KIND_LABEL: Record<PhoneKind, string> = {
  mobile: 'Mobile', home: 'Home', work: 'Work', additional: 'Additional', other: 'Other',
}

const truthy = (s: string) => /^(y|yes|true|1|x|billing)$/i.test(clean(s))

const oneLine = (a: Omit<HcpAddress, 'text'>) => {
  const stateZip = [a.state, a.postalCode].filter(Boolean).join(' ')
  return [a.line1, a.line2, a.city, stateZip].filter(Boolean).join(', ')
}

const PHONE_ALIASES: Record<string, PhoneKind> = {
  mobilenumber: 'mobile', mobile: 'mobile', mobilephone: 'mobile', cellphone: 'mobile',
  cell: 'mobile', cellnumber: 'mobile', phone: 'mobile', phonenumber: 'mobile',
  customerphone: 'mobile', customermobilenumber: 'mobile',
  homenumber: 'home', homephone: 'home', home: 'home', customerhomenumber: 'home',
  worknumber: 'work', workphone: 'work', work: 'work', customerworknumber: 'work',
  additionalphonenumbers: 'additional', additionalphones: 'additional', additionalphone: 'additional',
  otherphone: 'additional', otherphonenumbers: 'additional', othernumbers: 'additional',
}

const EMAIL_ALIASES = new Set(['email', 'emails', 'emailaddress', 'customeremail'])
const EXTRA_EMAIL_ALIASES = new Set(['additionalemails', 'additionalemail', 'otheremails', 'otheremail'])

const FIELD_ALIASES: Record<string, string[]> = {
  firstName: ['firstname', 'customerfirstname', 'first'],
  lastName: ['lastname', 'customerlastname', 'last'],
  displayName: ['displayname', 'fullname', 'customername', 'name'],
  company: ['company', 'companyname', 'business', 'businessname'],
  jobTitle: ['jobtitle', 'role', 'title'],
  tags: ['tags', 'customertags'],
  notes: ['notes', 'customernotes', 'note'],
  id: ['id', 'customerid', 'hcpid', 'customeridnumber'],
}

const KIND_ORDER: PhoneKind[] = ['mobile', 'home', 'work', 'additional', 'other']

function phoneKindOf(key: string): PhoneKind | null {
  if (PHONE_ALIASES[key]) return PHONE_ALIASES[key]!
  if (key.includes('fax')) return null
  if (key.includes('phone') || key.includes('mobile') || key.endsWith('number') && (key.includes('home') || key.includes('work') || key.includes('cell'))) {
    if (key.includes('home')) return 'home'
    if (key.includes('work')) return 'work'
    if (key.includes('mobile') || key.includes('cell')) return 'mobile'
    return 'other'
  }
  return null
}

function splitMulti(raw: string): string[] {
  return raw.split(/[,;|/]/).map(s => s.trim()).filter(Boolean)
}

function firstEmail(raw: string): { primary: string, extras: string[] } {
  const parts = splitMulti(raw).map(s => s.replace(/^mailto:/i, '').trim()).filter(Boolean)
  return { primary: parts[0] ?? '', extras: parts.slice(1) }
}

/**
 * Parse the text of a Housecall Pro customers export. Pure: no I/O.
 * Headers match case- and whitespace-insensitively; missing columns are fine.
 * Mobile is the primary phone; home, then work, then any other phone column
 * fills in when mobile is empty. Extra numbers stay on `phones` and in notes.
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
  // Address columns are "Street Line 1", "City", … for set 1, "Address_1 Street Line 1"
  // on current HCP exports, and "<name>_2" / "Address_2 …" for later sets.
  // The first plain "Notes" is the customer's; a second plain "Notes" is address 1's.
  const plain = new Map<string, number>()
  const phoneCols: { kind: PhoneKind, index: number, header: string }[] = []
  const extraEmailCols: number[] = []
  const sets = new Map<number, Map<string, number>>()
  const addrCols = /^(?:address[\s_]*(\d+)[\s_-]*)?(streetline[12]|street|city|state|postalcode|zipcode|zip|billing|notes)(?:_(\d+))?$/
  const used = new Set<number>()

  rows[0]!.forEach((h, idx) => {
    const trimmed = h.replace(/^\uFEFF/, '').trim()
    const norm = trimmed.toLowerCase().replace(/\?/g, '').replace(/[\s-]+/g, '')
    const m = addrCols.exec(norm)
    if (m) {
      const base = m[2]!
      const n = Number(m[1] ?? m[3] ?? 1)
      const explicit = m[1] !== undefined || m[3] !== undefined
      if (base === 'notes' && !explicit && !plain.has('notes')) { plain.set('notes', idx); used.add(idx); return }
      const set = sets.get(n) ?? new Map<string, number>()
      const col = base === 'notes' ? 'addressnotes' : base === 'zip' || base === 'zipcode' ? 'postalcode' : base === 'street' ? 'streetline1' : base
      if (!set.has(col)) set.set(col, idx)
      sets.set(n, set)
      used.add(idx)
      return
    }
    const k = headerKey(h)
    if (!k) return
    const phoneKind = phoneKindOf(k)
    if (phoneKind) {
      phoneCols.push({ kind: phoneKind, index: idx, header: trimmed })
      used.add(idx)
      if (!plain.has(k)) plain.set(k, idx)
      return
    }
    if (EXTRA_EMAIL_ALIASES.has(k)) { extraEmailCols.push(idx); used.add(idx); return }
    if (EMAIL_ALIASES.has(k) && !plain.has('email')) { plain.set('email', idx); used.add(idx); return }
    for (const [field, names] of Object.entries(FIELD_ALIASES)) {
      if (names.includes(k) && !plain.has(field)) { plain.set(field, idx); used.add(idx); return }
    }
    if (!plain.has(k)) plain.set(k, idx)
  })

  const get = (r: string[], k: string) => { const i = plain.get(k); return i === undefined ? '' : clean(r[i]) }
  const seenIds = new Map<string, number>()
  const seenNamePhone = new Map<string, number>()
  const seenEmail = new Map<string, number>()
  const seenPhone = new Map<string, number>()

  for (let ri = 1; ri < rows.length; ri++) {
    const r = rows[ri]!
    const rowNo = ri + 1
    if (r.every((c) => !clean(c))) continue
    const first = get(r, 'firstName'), last = get(r, 'lastName')
    const display = get(r, 'displayName')
    const name = [first, last].filter(Boolean).join(' ') || display

    const phones: HcpPhone[] = []
    const seenDigits = new Set<string>()
    const ordered = [...phoneCols].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.index - b.index)
    for (const col of ordered) {
      for (const piece of splitMulti(clean(r[col.index]))) {
        if (!isReadablePhone(piece)) {
          const problem = `Row ${rowNo} has an unreadable ${PHONE_KIND_LABEL[col.kind]} phone "${piece}".`
          warnings.push({
            row: rowNo,
            code: 'invalid-phone',
            previewMessage: `${problem} It won't be saved as a phone.`,
            message: `${problem} It was not saved as a phone.`,
          })
          continue
        }
        const value = normalizePhone(piece)
        const digits = phoneDigits(piece)
        const stamp = digits || piece.toLowerCase()
        if (seenDigits.has(stamp)) continue
        seenDigits.add(stamp)
        phones.push({ kind: col.kind, value, raw: piece })
      }
    }
    const primary = phones.find(p => /^\+1\d{10}$/.test(p.value)) ?? phones[0]
    const phone = primary?.value ?? ''
    const homePhone = phones.find(p => p.kind === 'home')?.value ?? ''
    const workPhone = phones.find(p => p.kind === 'work')?.value ?? ''

    const emailParts = firstEmail(get(r, 'email'))
    const extraEmails = extraEmailCols.flatMap(i => splitMulti(clean(r[i])))
    const emails = [...emailParts.extras, ...extraEmails].filter((e, i, all) => e && all.findIndex(x => x.toLowerCase() === e.toLowerCase()) === i && e.toLowerCase() !== emailParts.primary.toLowerCase())
    const email = emailParts.primary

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
    const primaryAddr = addresses.find((a) => !a.billing) ?? addresses[0]

    const extraPhoneNote = phones.filter(p => p !== primary).map(p => `${p.kind[0]!.toUpperCase()}${p.kind.slice(1)}: ${p.value}`).join('; ')
    const extraEmailNote = emails.length ? `Other emails: ${emails.join(', ')}` : ''
    const notes = [get(r, 'notes'), extraPhoneNote ? `Other phones: ${extraPhoneNote}` : '', extraEmailNote].filter(Boolean).join('\n')

    const externalId = get(r, 'id')
    const c: HcpCustomer = {
      name: name || get(r, 'company') || email || phone,
      phone, email,
      address: primaryAddr?.text ?? '',
      notes,
      externalId,
      company: get(r, 'company'),
      jobTitle: get(r, 'jobTitle'),
      workPhone,
      homePhone,
      phones,
      emails,
      tags: get(r, 'tags').split(/[,;]/).map((t) => t.trim()).filter(Boolean),
      addresses,
      row: rowNo,
    }

    if (externalId) {
      const prev = seenIds.get(externalId)
      if (prev !== undefined) warnings.push({ row: rowNo, code: 'duplicate-id', message: `Row ${rowNo} repeats HCP ID ${externalId} (first seen on row ${prev}).` })
      else seenIds.set(externalId, rowNo)
    }
    const pd = phoneDigits(phone)
    if (name && pd) {
      const k = `${name.toLowerCase().replace(/\s+/g, ' ')}|${pd.slice(-10)}`
      const prev = seenNamePhone.get(k)
      if (prev !== undefined) warnings.push({ row: rowNo, code: 'duplicate-name-phone', message: `Row ${rowNo} has the same name and phone as row ${prev}.` })
      else seenNamePhone.set(k, rowNo)
    }
    if (email) {
      const ek = email.toLowerCase()
      const prev = seenEmail.get(ek)
      if (prev !== undefined) warnings.push({ row: rowNo, code: 'duplicate-email', message: `Row ${rowNo} repeats email ${email} (first seen on row ${prev}). This duplicate is skipped.` })
      else seenEmail.set(ek, rowNo)
    }
    for (const p of phones) {
      const d = phoneDigits(p.value)
      if (d.length < 10) continue
      const prev = seenPhone.get(d)
      if (prev !== undefined && prev !== rowNo) {
        warnings.push({ row: rowNo, code: 'duplicate-phone', message: `Row ${rowNo} repeats phone ${p.value} (first seen on row ${prev}). Listed as a possible duplicate and still imported unless the name also matches.` })
        break
      }
      if (prev === undefined) seenPhone.set(d, rowNo)
    }
    customers.push(c)
  }

  const unknownColumns = rows[0]!.filter((h, i) => clean(h) && !used.has(i)).map(h => h.replace(/^\uFEFF/, '').trim())
  return unknownColumns.length ? { customers, warnings, unknownColumns } : { customers, warnings }
}
