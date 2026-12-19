import { discountProblem } from '../../shared/utils/linePricing'
import type { AddOn, QuoteOption } from './types'

/** Customer-facing quote content that is safe to send and approve. */
export function quoteContentProblem(q: { options?: QuoteOption[] | null, addOns?: AddOn[] | null } | null | undefined): string | null {
  // Stored drafts can be missing options entirely (#220). That is a problem
  // to show, not a crash.
  if (!q || !Array.isArray(q.options) || q.options.length === 0) return 'Add at least one option before sending.'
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
      const problem = discountProblem(item)
      if (problem) return `${label}: ${problem}`
    }
  }
  if (Array.isArray(q.addOns) && q.addOns.some((item) => item && (!Number.isFinite(item.price) || item.price < 0))) return 'Optional extras cannot have negative prices.'
  return null
}
