import { hasDiscount, type LineDiscount } from '../../shared/utils/linePricing'
/**
 * Customer estimate presentation.
 *
 * Prices come only from numbers already stored on the quote (or, for a
 * deposit, on the invoice). Nothing here looks up the pricebook or fills in
 * a missing price. Options, features, and items may be missing on older
 * stored records; every helper treats that as "not there".
 */
import { visibleFeatures } from './features'
import { itemsTotal, money } from './helpers'
import { depositDue } from './payments'
import type { Deposit, Invoice } from './types'

/** Stored text, unchanged. Missing values are blank. Names are not rewritten. */
function storedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

interface LooseOption {
  id?: unknown
  tier?: unknown
  name?: unknown
  tagline?: unknown
  badge?: unknown
  warranty?: unknown
  features?: unknown
  items?: unknown
}

function asOptions(options: unknown): LooseOption[] {
  if (!Array.isArray(options)) return []
  return options.filter((o): o is LooseOption => !!o && typeof o === 'object')
}

function itemName(item: unknown): string {
  if (!item || typeof item !== 'object') return ''
  return storedText((item as { name?: unknown }).name)
}

/** Sum of qty × price already stored on the option. Missing lines add nothing. */
export function recordedOptionTotal(option: { items?: unknown, total?: unknown } | null | undefined): number {
  const items = Array.isArray(option?.items) ? option.items : []
  const lines = items.filter((i): i is { qty?: unknown, price?: unknown, discount?: LineDiscount } => !!i && typeof i === 'object')
  const hasPrice = lines.some((i) => typeof i.price === 'number' && Number.isFinite(i.price))
  // Public quotes with the breakdown off keep the option total and drop line prices.
  if (!hasPrice && typeof option?.total === 'number' && Number.isFinite(option.total)) return option.total
  return itemsTotal(lines.map((i) => ({
    discount: i.discount,
    qty: typeof i.qty === 'number' && Number.isFinite(i.qty) ? i.qty : 0,
    price: typeof i.price === 'number' && Number.isFinite(i.price) ? i.price : 0,
  })))
}

/** True when the customer page shows this extra's price. */
export function showsAddonPrice(price: unknown): price is number {
  return typeof price === 'number' && Number.isFinite(price)
}

/**
 * Customer payload for a shared link. With the breakdown off, line prices
 * are removed and each option keeps the total those prices added up to.
 */
export function publicCustomerQuote<T extends object>(quote: T): T {
  const source = quote as T & { si?: unknown, o?: unknown }
  const options = Array.isArray(source.o) ? source.o : []
  if (source.si === true && !hasDiscount(options)) return quote
  return {
    ...source,
    ...(source.si === true ? { si: false } : {}),
    o: options.map((opt) => {
      if (!opt || typeof opt !== 'object') return opt
      const option = opt as { items?: unknown, total?: unknown }
      const total = recordedOptionTotal(option)
      const items = Array.isArray(option.items) ? option.items : []
      return {
        ...option,
        total,
        items: items.map((item) => {
          if (!item || typeof item !== 'object') return item
          const { price: _price, discount: _discount, ...rest } = item as { discount?: unknown, price?: unknown }
          return rest
        }),
      }
    }),
  } as T
}

/** Benefit bullets. Feature lines win. With none, the stored line names (no prices). */
export function benefitLines(option: { warranty?: unknown, features?: unknown, items?: unknown } | null | undefined): string[] {
  const features = Array.isArray(option?.features) ? option.features.filter((f): f is string => typeof f === 'string') : []
  const warranty = typeof option?.warranty === 'string' ? option.warranty : undefined
  const fromFeatures = visibleFeatures({ warranty, features }).map(storedText).filter(Boolean)
  const items = Array.isArray(option?.items) ? option.items : []
  // Variants can share a customer name. Collapse only the displayed bullets,
  // keeping every priced line in the option total and optional breakdown.
  const bullets = fromFeatures.length ? fromFeatures : items.map(itemName).filter(Boolean)
  return [...new Set(bullets)]
}

export interface PresentedOption {
  id: string
  tier: string
  name: string
  tagline: string
  badge: string
  recommended: boolean
  warranty: string
  benefits: string[]
  /** Option total from the stored lines. Not a pricebook lookup. */
  total: number
}

/**
 * Options in presentation order: by total, highest first (the default
 * "high-low" setting), regardless of badge. The badged option keeps its price
 * position. Options without an id are skipped.
 */
export function presentOptions(options: unknown, order: unknown): PresentedOption[] {
  const indexed = asOptions(options).map((o, index) => ({ o, index }))
  const dir = order === 'low-high' ? 1 : order === 'high-low' ? -1 : 0
  if (dir) {
    indexed.sort((a, b) => dir * (recordedOptionTotal(a.o) - recordedOptionTotal(b.o)) || a.index - b.index)
  }
  // The badge marks an option. It never moves it: order is price only.
  const rec = indexed.find(({ o }) => typeof o.badge === 'string' && o.badge.trim().length > 0)
  const recommendedId = typeof rec?.o.id === 'string' ? rec.o.id : undefined
  const out: PresentedOption[] = []
  for (const { o } of indexed) {
    if (typeof o.id !== 'string' || !o.id) continue
    const badge = storedText(o.badge)
    out.push({
      id: o.id,
      tier: storedText(o.tier),
      name: storedText(o.name) || 'Option',
      tagline: storedText(o.tagline),
      badge,
      recommended: o.id === recommendedId,
      warranty: storedText(o.warranty),
      benefits: benefitLines(o),
      total: recordedOptionTotal(o),
    })
  }
  return out
}

export interface DepositFact {
  amount: number
  due: number
}

/**
 * Deposit status from an invoice record. No deposit object, or a non-number
 * amount, means nothing was requested. Due comes from payments already stored.
 */
export function depositFactFromInvoice(data: unknown): DepositFact | null {
  if (!data || typeof data !== 'object') return null
  const row = data as Partial<Invoice>
  const amount = row.deposit && typeof row.deposit.amount === 'number' && Number.isFinite(row.deposit.amount)
    ? row.deposit.amount
    : null
  if (amount == null || amount <= 0) return null
  const total = typeof row.total === 'number' && Number.isFinite(row.total) ? row.total : amount
  const deposit: Deposit = {
    type: row.deposit?.type === 'percent' ? 'percent' : 'amount',
    value: typeof row.deposit?.value === 'number' && Number.isFinite(row.deposit.value) ? row.deposit.value : amount,
    amount,
    requestedAt: typeof row.deposit?.requestedAt === 'string' ? row.deposit.requestedAt : '',
  }
  return { amount, due: depositDue({ total, deposit, payment: row.payment, payments: row.payments }) }
}

export interface WorkLine {
  name: string
  /**
   * qty × unit price from the line. Null when either number is missing,
   * so a blank price is not shown as $0.
   */
  price: number | null
}

/** Named work lines, with a price only when both qty and unit price are stored. */
export function workLines(option: { items?: unknown } | null | undefined): WorkLine[] {
  const items = Array.isArray(option?.items) ? option.items : []
  const lines: WorkLine[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const name = storedText((item as { name?: unknown }).name)
    if (!name) continue
    const qty = (item as { qty?: unknown }).qty
    const unit = (item as { price?: unknown }).price
    const qtyN = typeof qty === 'number' && Number.isFinite(qty) ? qty : null
    const unitN = typeof unit === 'number' && Number.isFinite(unit) ? unit : null
    lines.push({
      name: qtyN != null && qtyN !== 1 ? `${name} × ${qtyN}` : name,
      price: qtyN != null && unitN != null ? qtyN * unitN : null,
    })
  }
  return lines
}

/**
 * Per-line prices for the customer. Only when this quote's breakdown flag
 * is on (#25). Off, missing, or anything else: no line prices.
 */
export function customerLinePrices(option: { items?: unknown } | null | undefined, showItems: unknown): WorkLine[] {
  if (showItems !== true) return []
  return workLines(option)
}

/** One option starts selected. An approval wins. Several options wait for a tap. */
export function startingOptionId(approvedId: string | undefined, ids: readonly string[]): string | undefined {
  if (approvedId) return approvedId
  return ids.length === 1 ? ids[0] : undefined
}

/** One rule for the walkthrough and the overview: show the breakdown only when it has lines. */
export function showsLineBreakdown(option: { items?: unknown } | null | undefined, showItems: unknown): boolean {
  return customerLinePrices(option, showItems).length > 0
}

/** Deposit wording for the approval moment. Null when no deposit is on record. */
export function depositStatus(fact: DepositFact | null | undefined): string | null {
  if (!fact || !Number.isFinite(fact.amount) || fact.amount <= 0) return null
  const amount = fact.amount
  const due = Number.isFinite(fact.due) ? fact.due : amount
  if (due <= 0) return `Deposit ${money(amount)} received`
  if (due < amount) return `Deposit ${money(due)} still due`
  return `Deposit due ${money(due)}`
}

export interface ApprovalMoment {
  title: string
  option: string
  signed: string
  deposit: string | null
  next: string
}

export function approvalMoment(input: {
  optionName?: unknown
  signedName?: unknown
  deposit?: DepositFact | null
}): ApprovalMoment {
  const option = storedText(input.optionName)
  const signedName = typeof input.signedName === 'string' ? input.signedName.trim() : ''
  return {
    title: "You're approved",
    option: option || 'the option you chose',
    signed: signedName ? `Approved by ${signedName}` : 'Approved',
    deposit: depositStatus(input.deposit),
    next: "We'll text or call to lock in your time",
  }
}
