import { toRaw } from 'vue'
import type { CatalogItem, LineItem, Quote, QuoteOption } from './types'

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

/** Line item from a pricebook entry, optionally a specific variant of it. */
export function lineFromCatalog(c: CatalogItem, variantId?: string): LineItem {
  const v = c.variants?.find((x) => x.id === variantId)
  return {
    id: uid(),
    name: c.customerName ?? (v ? `${c.name} - ${v.name}` : c.name),
    description: c.description,
    qty: 1,
    price: v ? v.price : c.price,
    cost: v ? v.cost : c.cost,
    catalogId: c.id,
    variantId: v?.id,
    ...(c.warrantyMonths !== undefined ? { warrantyMonths: c.warrantyMonths } : {}),
  }
}

/**
 * Does this line item come from that pricebook item? Uses the stored id, or
 * the name for line items created before ids were stored.
 */
export function linksTo(li: LineItem, c: CatalogItem) {
  if (li.catalogId) return li.catalogId === c.id
  return li.name === c.name || li.name.startsWith(`${c.name} - `)
}

/** The variant refreshLine would copy, matched by id, then by the line's name. */
function matchedVariant(li: Pick<LineItem, 'variantId' | 'name'>, c: CatalogItem) {
  return c.variants?.find((x) => x.id === li.variantId)
    ?? c.variants?.find((x) => li.name === `${c.name} - ${x.name}`)
}

/**
 * The price refreshLine would copy onto this line: the matched variant's
 * price, or the item's price. Undefined when the line would be left alone
 * (its variant is gone). This is that stored number, not a new price.
 */
export function catalogLinePrice(li: Pick<LineItem, 'variantId' | 'name'>, c: CatalogItem): number | undefined {
  const v = matchedVariant(li, c)
  if (c.variants?.length && !v) return undefined
  return v ? v.price : c.price
}

/** Copy a pricebook item's current name, price, cost and description onto a line item. */
export function refreshLine(li: LineItem, c: CatalogItem) {
  const v = matchedVariant(li, c)
  if (c.variants?.length && !v) return // its variant was deleted: leave it alone
  Object.assign(li, {
    name: c.customerName ?? (v ? `${c.name} - ${v.name}` : c.name),
    price: v ? v.price : c.price,
    cost: v ? v.cost : c.cost,
    description: c.description,
    catalogId: c.id,
    variantId: v?.id,
  })
  // The item's stated term follows it onto the line; an item with no
  // structured term leaves the line's term untouched.
  if (c.warrantyMonths !== undefined) li.warrantyMonths = c.warrantyMonths
}

/** Short plain-words hint for the common variant names, shown beside them in pickers. */
export function variantHint(name: string): string {
  const n = name.trim().toLowerCase().replace(/[^a-z]/g, '')
  if (n === 'addon') return 'with another repair'
  if (n === 'standalone') return 'on its own'
  return ''
}

/** Price shown for a pricebook entry: a range when it has variants. */
export function catalogPrice(c: CatalogItem) {
  if (!c.variants?.length) return money(c.price)
  const p = c.variants.map((v) => v.price)
  const lo = Math.min(...p), hi = Math.max(...p)
  return lo === hi ? money(lo) : `${money(lo)} - ${money(hi)}`
}

const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0, minimumFractionDigits: 0 })
const usdCents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 })
/** Whole dollars stay "$799". Any cents show two digits, so $143.50 is never "$143.5". */
export const money = (n: number) => {
  const cents = Math.round((Number(n) || 0) * 100)
  return (Math.abs(cents) % 100 === 0 ? usdWhole : usdCents).format(cents / 100)
}

export const itemsTotal = (items: Pick<LineItem, 'qty' | 'price'>[]) =>
  items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0)

export const itemsCost = (items: LineItem[]) =>
  items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.cost) || 0), 0)

export const optionTotal = (o: Pick<QuoteOption, 'items'>) => itemsTotal(o.items)

/**
 * Options as stored on this device. A template or draft can omit the array,
 * or hold a null entry, and list screens still have to render.
 */
export function listedOptions<T extends object>(options: unknown): T[] {
  if (!Array.isArray(options)) return []
  return options.filter((o): o is T => !!o && typeof o === 'object')
}

/** Gross margin as a 0-100 percentage, or null when no costs are entered. */
export const margin = (o: QuoteOption) => {
  const price = optionTotal(o)
  const cost = itemsCost(o.items)
  if (!price || !cost) return null
  return ((price - cost) / price) * 100
}

/** Deep copy with fresh ids, so a template's options can be edited per quote. */
/** A copy with new ids. Who added the original doesn't carry over. */
export const cloneOption = (o: QuoteOption): QuoteOption => {
  const { addedBy: _by, ...rest } = structuredClone(toRaw(o))
  const items = Array.isArray(o.items) ? o.items : []
  return { ...rest, id: uid(), items: items.map(({ addedBy: _i, ...i }) => ({ ...toRaw(i), id: uid() })) }
}
/** Mark an option and its lines as added by a tech (they may change or remove them). */
export const markAddedBy = (o: QuoteOption, userId: string): QuoteOption => {
  o.addedBy = userId
  for (const i of o.items) i.addedBy = userId
  return o
}

export const quoteDate = (q: Pick<Quote, 'createdAt'>) =>
  new Date(q.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** Default quote title once the customer's name is known: "Jane Smith's quote". */
export const customerQuoteTitle = (name: string) => {
  const clean = name.trim().replace(/\s+/g, ' ')
  return clean ? `${clean}’s quote` : ''
}
