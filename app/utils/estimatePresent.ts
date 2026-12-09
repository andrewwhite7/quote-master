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

/**
 * Supplier brands named in the seeded pricebook. DuraMaster is the one
 * customers may see. Anything else in this list is removed from customer copy.
 */
const HIDDEN_SUPPLIERS = ['LiftMaster', 'Chamberlain'] as const

export function customerFacingText(value: unknown): string {
  if (typeof value !== 'string') return ''
  const startedUpper = /^[A-Z]/.test(value.trim())
  let text = value
  for (const name of HIDDEN_SUPPLIERS) {
    text = text.replace(new RegExp(`\\b${name}(?:'s)?\\b`, 'gi'), '')
  }
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/^[,.;:\s]+/, '').trim()
  if (startedUpper && /^[a-z]/.test(text)) text = text[0]!.toUpperCase() + text.slice(1)
  return text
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
  return customerFacingText((item as { name?: unknown }).name)
}

/** Sum of qty × price already stored on the option. Missing lines add nothing. */
export function recordedOptionTotal(option: { items?: unknown } | null | undefined): number {
  const items = Array.isArray(option?.items) ? option.items : []
  const lines = items.filter((i): i is { qty?: unknown, price?: unknown } => !!i && typeof i === 'object')
  return itemsTotal(lines.map((i) => ({
    qty: typeof i.qty === 'number' && Number.isFinite(i.qty) ? i.qty : 0,
    price: typeof i.price === 'number' && Number.isFinite(i.price) ? i.price : 0,
  })))
}

/** Benefit bullets. Feature lines win. With none, the stored line names (no prices). */
export function benefitLines(option: { warranty?: unknown, features?: unknown, items?: unknown } | null | undefined): string[] {
  const features = Array.isArray(option?.features) ? option.features.filter((f): f is string => typeof f === 'string') : []
  const warranty = typeof option?.warranty === 'string' ? option.warranty : undefined
  const fromFeatures = visibleFeatures({ warranty, features }).map(customerFacingText).filter(Boolean)
  if (fromFeatures.length) return fromFeatures
  const items = Array.isArray(option?.items) ? option.items : []
  return items.map(itemName).filter(Boolean)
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
 * Options in presentation order: the recommended one first, then the rest in
 * the company's present order. Options without an id are skipped.
 */
export function presentOptions(options: unknown, order: unknown): PresentedOption[] {
  const indexed = asOptions(options).map((o, index) => ({ o, index }))
  const dir = order === 'low-high' ? 1 : order === 'high-low' ? -1 : 0
  if (dir) {
    indexed.sort((a, b) => dir * (recordedOptionTotal(a.o) - recordedOptionTotal(b.o)) || a.index - b.index)
  }
  const rec = indexed.findIndex(({ o }) => typeof o.badge === 'string' && o.badge.trim().length > 0)
  if (rec > 0) {
    const [row] = indexed.splice(rec, 1)
    indexed.unshift(row!)
  }
  const recommendedId = rec >= 0 && typeof indexed[0]?.o.id === 'string' ? indexed[0].o.id : undefined
  const out: PresentedOption[] = []
  for (const { o } of indexed) {
    if (typeof o.id !== 'string' || !o.id) continue
    const badge = customerFacingText(o.badge)
    out.push({
      id: o.id,
      tier: customerFacingText(o.tier),
      name: customerFacingText(o.name) || 'Option',
      tagline: customerFacingText(o.tagline),
      badge,
      recommended: o.id === recommendedId,
      warranty: customerFacingText(o.warranty),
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

/** One line for the approval moment. Wording only; amounts only from `fact`. */
export function depositStatus(fact: DepositFact | null | undefined): string {
  if (!fact || !Number.isFinite(fact.amount) || fact.amount <= 0) return 'No deposit requested'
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
  deposit: string
  next: string
}

export function approvalMoment(input: {
  optionName?: unknown
  signedName?: unknown
  deposit?: DepositFact | null
}): ApprovalMoment {
  const option = customerFacingText(input.optionName)
  const signedName = typeof input.signedName === 'string' ? input.signedName.trim() : ''
  return {
    title: "You're approved",
    option: option || 'the option you chose',
    signed: signedName ? `Approved by ${signedName}` : 'Approved',
    deposit: depositStatus(input.deposit),
    next: "We'll be in touch to schedule",
  }
}
