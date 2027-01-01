import { discountProblem } from '../../shared/utils/linePricing'
import { optionTotal } from './helpers'
import type { AddOn, Customer, QuoteOption } from './types'
import { customerNameProblem } from './customers'

/** Highest line, add-on, or option amount the office can save or send. */
export const MAX_QUOTE_AMOUNT = 1_000_000

export function amountProblem(price: unknown, label = 'Price'): string | null {
  const n = typeof price === 'number' ? price : Number(price)
  if (!Number.isFinite(n) || n < 0) return `${label} can't be negative.`
  if (n > MAX_QUOTE_AMOUNT) return `${label} can't be more than $1,000,000.`
  return null
}

/** True when every option totals $0, so sending needs an extra confirmation. */
export function quoteIsZeroTotal(q: { options?: QuoteOption[] | null } | null | undefined): boolean {
  if (!q || !Array.isArray(q.options) || !q.options.length) return false
  return q.options.every((option) => option && optionTotal({ items: Array.isArray(option.items) ? option.items : [] }) === 0)
}

/** Customer-facing quote content that is safe to send and approve. */
export function quoteContentProblem(q: { options?: QuoteOption[] | null, addOns?: AddOn[] | null, customer?: Partial<Customer> | null } | null | undefined): string | null {
  // Stored drafts can be missing options entirely (#220). That is a problem
  // to show, not a crash.
  if (!q || !Array.isArray(q.options) || q.options.length === 0) return 'Add at least one option before sending.'
  if (q.customer !== undefined) {
    const nameless = customerNameProblem(q.customer)
    if (nameless) return nameless
  }
  for (const [index, option] of q.options.entries()) {
    if (!option || typeof option !== 'object') return 'Add at least one option before sending.'
    const name = typeof option.name === 'string' ? option.name.trim() : ''
    const tier = typeof option.tier === 'string' ? option.tier.trim() : ''
    const label = name || tier || `Option ${index + 1}`
    if (!name) return `Name ${label === `Option ${index + 1}` ? label.toLowerCase() : `the ${label} option`} before sending.`
    const items = Array.isArray(option.items) ? option.items : []
    if (!items.length) return `Add at least one line item to ${label} before sending.`
    for (const item of items) {
      if (!item || typeof item !== 'object') return `Name every line item in ${label} before sending.`
      const itemName = typeof item.name === 'string' ? item.name.trim() : ''
      if (!itemName) return `Name every line item in ${label} before sending.`
      if (!Number.isFinite(item.qty) || item.qty <= 0) return `Use a quantity greater than zero in ${label}.`
      if (!Number.isFinite(item.price) || item.price < 0) return `Negative prices aren't allowed in ${label}. Use Discount on the line item instead.`
      const over = amountProblem(item.price, `A price in ${label}`)
      if (over) return over
      const problem = discountProblem(item)
      if (problem) return `${label}: ${problem}`
    }
    const optionOver = amountProblem(optionTotal(option), `${label} total`)
    if (optionOver) return optionOver
  }
  if (Array.isArray(q.addOns) && q.addOns.some((item) => item && (!Number.isFinite(item.price) || item.price < 0))) return 'Optional extras cannot have negative prices.'
  if (Array.isArray(q.addOns) && q.addOns.some((item) => item && amountProblem(item.price))) return 'Optional extras cannot be more than $1,000,000.'
  return null
}
