import { toRaw } from 'vue'
import type { CatalogItem, LineItem, Quote, QuoteOption } from './types'

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

/** Line item from a pricebook entry, optionally a specific variant of it. */
export function lineFromCatalog(c: CatalogItem, variantId?: string): LineItem {
  const v = c.variants?.find((x) => x.id === variantId)
  return {
    id: uid(),
    name: v ? `${c.name} - ${v.name}` : c.name,
    description: c.description,
    qty: 1,
    price: v ? v.price : c.price,
    cost: v ? v.cost : c.cost,
  }
}

/** Price shown for a pricebook entry: a range when it has variants. */
export function catalogPrice(c: CatalogItem) {
  if (!c.variants?.length) return money(c.price)
  const p = c.variants.map((v) => v.price)
  const lo = Math.min(...p), hi = Math.max(...p)
  return lo === hi ? money(lo) : `${money(lo)} - ${money(hi)}`
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 0 })
export const money = (n: number) => usd.format(Math.round(n * 100) / 100)

export const itemsTotal = (items: Pick<LineItem, 'qty' | 'price'>[]) =>
  items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0)

export const itemsCost = (items: LineItem[]) =>
  items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.cost) || 0), 0)

export const optionTotal = (o: Pick<QuoteOption, 'items'>) => itemsTotal(o.items)

/** Gross margin as a 0-100 percentage, or null when no costs are entered. */
export const margin = (o: QuoteOption) => {
  const price = optionTotal(o)
  const cost = itemsCost(o.items)
  if (!price || !cost) return null
  return ((price - cost) / price) * 100
}

/** Deep copy with fresh ids, so a template's options can be edited per quote. */
export const cloneOption = (o: QuoteOption): QuoteOption => ({
  ...structuredClone(toRaw(o)),
  id: uid(),
  items: o.items.map((i) => ({ ...toRaw(i), id: uid() })),
})

export const quoteDate = (q: Pick<Quote, 'createdAt'>) =>
  new Date(q.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
