import type { Customer, Quote, SavedCustomer } from './types'

export const digits = (s: string) => (s || '').replace(/\D/g, '').slice(-10)
const norm = (s: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ')

/** Name tokens: case, spacing, and punctuation do not make two names different. */
export function nameTokens(s: string): string[] {
  return (s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean)
}

export const nameKey = (s: string) => nameTokens(s).join(' ')

const phoneMatch = (a: Customer, b: Customer) => {
  const pa = digits(a.phone), pb = digits(b.phone)
  return pa.length >= 7 && pa === pb
}

const emailMatch = (a: Customer, b: Customer) => {
  const ea = norm(a.email), eb = norm(b.email)
  return !!ea && ea === eb
}

/**
 * Names that can belong to the same person. Exact match after case,
 * whitespace, and punctuation. A shorter name that starts the longer name
 * ("Pat", or "QA566 Pat" vs "QA566 Pat Matchson") is allowed only when
 * `allowFirstName` is set (phone or email already matched exactly).
 * Clearly different names stay separate.
 */
export function namesCompatible(a: string, b: string, allowFirstName = false): boolean {
  const ta = nameTokens(a), tb = nameTokens(b)
  if (!ta.length || !tb.length) return true
  if (ta.join(' ') === tb.join(' ')) return true
  if (!allowFirstName) return false
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta]
  return short.length < long.length && short.every((token, i) => long[i] === token)
}

/**
 * Is this the same person? Conservative on purpose, so two different
 * "John Smith"s never get merged:
 * - same phone number (last 10 digits), or
 * - same email, or
 * - same name AND same address.
 */
export function sameCustomer(a: Customer, b: Customer) {
  if (phoneMatch(a, b) || emailMatch(a, b)) return true
  return !!nameKey(a.name) && nameKey(a.name) === nameKey(b.name) && !!norm(a.address) && norm(a.address) === norm(b.address)
}

/**
 * Saved customer this person may link to. Considers every phone/email/name
 * match, not only the first, and refuses a record whose name clearly belongs
 * to someone else.
 */
export function findCustomer(list: SavedCustomer[], c: Customer) {
  const compatible = list.filter((x) => {
    if (!sameCustomer(x, c)) return false
    return namesCompatible(x.name, c.name, phoneMatch(x, c) || emailMatch(x, c))
  })
  if (!compatible.length) return undefined
  const incoming = nameKey(c.name)
  if (incoming) {
    const exact = compatible.find((x) => nameKey(x.name) === incoming)
    if (exact) return exact
  }
  return compatible[0]
}

/** Saved customers matching what's being typed (name, phone, email or address). */
export function searchCustomers(list: SavedCustomer[], q: string, limit = 6) {
  const s = norm(q)
  if (s.length < 2) return []
  const d = digits(q)
  return list
    .filter((c) => norm(c.name).includes(s) || norm(c.address).includes(s) || norm(c.email).includes(s) || (d.length >= 3 && digits(c.phone).includes(d)))
    .sort((a, b) => Number(norm(b.name).startsWith(s)) - Number(norm(a.name).startsWith(s)) || a.name.localeCompare(b.name))
    .slice(0, limit)
}

const text = (s: unknown) => (typeof s === 'string' ? s : '').trim()

/** Worth saving: has a name, and it's not just one stray letter. */
export const hasCustomerDetails = (c?: Customer | null) => !!c && text(c.name).length >= 2

/** Saved customer needs a name, a phone, or an email. Address-only is not enough. */
export function customerSaveProblem(c?: Partial<Customer> | null): string | null {
  if (!c) return 'Add a name, phone, or email.'
  if (text(c.name) || text(c.phone) || text(c.email)) return null
  return 'Add a name, phone, or email.'
}

/** A quote or job cannot go out under a nameless customer. */
export function customerNameProblem(c?: Partial<Customer> | null): string | null {
  return text(c?.name) ? null : 'Add the customer’s name.'
}

/** Same name and phone as another saved customer. Warn; do not block. */
export function duplicateNamePhone(
  list: SavedCustomer[],
  c: Partial<Customer>,
  exceptId?: string,
): SavedCustomer | undefined {
  const nk = nameKey(c.name || '')
  const phone = digits(c.phone || '')
  if (!nk || phone.length < 7) return undefined
  return list.find((x) => x.id !== exceptId && nameKey(x.name) === nk && digits(x.phone) === phone)
}

/** First letters of up to two words. Uses code points so emoji stay intact. */
const deletedKey = (orgId: string) => `qm.${orgId}.deletedCustomers`

export function readDeletedCustomers(orgId: string): string[] {
  if (!orgId || typeof localStorage === 'undefined') return []
  try {
    const raw = JSON.parse(localStorage.getItem(deletedKey(orgId)) || '[]') as unknown
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function rememberDeletedCustomer(orgId: string, id: string) {
  if (!orgId || !id || typeof localStorage === 'undefined') return
  const ids = readDeletedCustomers(orgId)
  if (ids.includes(id)) return
  try { localStorage.setItem(deletedKey(orgId), JSON.stringify([...ids, id])) } catch { /* private mode */ }
}

export function forgetDeletedCustomer(orgId: string, id: string) {
  if (!orgId || typeof localStorage === 'undefined') return
  try { localStorage.setItem(deletedKey(orgId), JSON.stringify(readDeletedCustomers(orgId).filter((x) => x !== id))) } catch { /* private mode */ }
}

export function customerInitials(name: string): string {
  const words = (name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2)
  const letters = words.map((w) => {
    const first = [...w][0]
    return first ? first.toLocaleUpperCase() : ''
  }).join('')
  return letters || '?'
}

export const pickDetails = (c?: Partial<Customer> | null): Customer => ({
  name: text(c?.name),
  phone: text(c?.phone),
  email: text(c?.email),
  address: text(c?.address),
})

/** Copy source fields onto target only where target is blank. Never overwrites. */
export function fillBlankDetails(target: Customer, source: Partial<Customer> | null | undefined): boolean {
  const from = pickDetails(source)
  let changed = false
  for (const field of ['name', 'phone', 'email', 'address'] as const) {
    if (!text(target[field]) && from[field]) {
      target[field] = from[field]
      changed = true
    }
  }
  return changed
}

export function quotesForCustomer(quotes: Quote[], id: string) {
  return quotes.filter((q) => q.customerId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Unsaved "+ Customer" drafts stay in memory until Save. They are not written or uploaded. */
export function customersForStorage<T extends { id: string }>(customers: T[], draftIds: readonly string[] | undefined): T[] {
  if (!draftIds?.length) return customers
  const hold = new Set(draftIds)
  return customers.filter((c) => !hold.has(c.id))
}

export function isDraftCustomer(id: string, draftIds: readonly string[] | undefined): boolean {
  return !!draftIds?.includes(id)
}
