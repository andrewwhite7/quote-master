import type { AddOn, QuoteOption } from './types'

/** Customer-facing quote content that is safe to send and approve. */
export function quoteContentProblem(q: { options: QuoteOption[], addOns?: AddOn[] }): string | null {
  if (!q.options.length) return 'Add at least one option before sending.'
  for (const [index, option] of q.options.entries()) {
    const label = option.name.trim() || option.tier.trim() || `Option ${index + 1}`
    if (!option.name.trim()) return `Name ${label === `Option ${index + 1}` ? label.toLowerCase() : `the ${label} option`} before sending.`
    if (!option.items.length) return `Add at least one line item to ${label} before sending.`
    for (const item of option.items) {
      if (!item.name.trim()) return `Name every line item in ${label} before sending.`
      if (!Number.isFinite(item.qty) || item.qty <= 0) return `Use a quantity greater than zero in ${label}.`
      if (!Number.isFinite(item.price) || item.price < 0) return `Negative prices aren't allowed in ${label}. Add discounts as a separate approved adjustment instead.`
    }
  }
  if (q.addOns?.some((item) => !Number.isFinite(item.price) || item.price < 0)) return 'Optional extras cannot have negative prices.'
  return null
}
