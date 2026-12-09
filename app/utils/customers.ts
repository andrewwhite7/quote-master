import type { Customer, Quote, SavedCustomer } from './types'

export const digits = (s: string) => (s || '').replace(/\D/g, '').slice(-10)
const norm = (s: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * Is this the same person? Conservative on purpose, so two different
 * "John Smith"s never get merged:
 * - same phone number (last 10 digits), or
 * - same email, or
 * - same name AND same address.
 */
export function sameCustomer(a: Customer, b: Customer) {
  const pa = digits(a.phone), pb = digits(b.phone)
  if (pa.length >= 7 && pa === pb) return true
  const ea = norm(a.email), eb = norm(b.email)
  if (ea && ea === eb) return true
  return !!norm(a.name) && norm(a.name) === norm(b.name) && !!norm(a.address) && norm(a.address) === norm(b.address)
}

export function findCustomer(list: SavedCustomer[], c: Customer) {
  return list.find((x) => sameCustomer(x, c))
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

export const pickDetails = (c?: Partial<Customer> | null): Customer => ({
  name: text(c?.name),
  phone: text(c?.phone),
  email: text(c?.email),
  address: text(c?.address),
})

export function quotesForCustomer(quotes: Quote[], id: string) {
  return quotes.filter((q) => q.customerId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
