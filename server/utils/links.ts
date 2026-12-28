import { discountProblem, hasDiscount, netTotal, type LineDiscount } from '../../shared/utils/linePricing'
import { createHash, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'

/** What the customer agrees to by ticking the box. Same wording as app/utils/esign.ts. */
export const CONSENT_TEXT = 'I agree to sign electronically and to receive this agreement and related records electronically.'

/** 128 random bits: a link can't be guessed. */
export const newToken = () => randomBytes(16).toString('base64url')

/** JSON with sorted keys, so the same quote always hashes the same. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/** Belt and braces: whatever a device sends, costs never reach a customer. */
export function stripPrivate(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripPrivate)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (k === 'cost' || k === 'partsCost') continue
      out[k] = stripPrivate(x)
    }
    return out
  }
  return v
}

export interface SnapshotOption { id: string, tier?: string, name: string, items: Array<{ name: string, qty: number, price: number, discount?: LineDiscount }> }
export interface Snapshot { si?: boolean, n: number, o: SnapshotOption[], a: Array<{ id: string, name: string, price: number }>, c?: { name?: string } }

/** Minimal shape check of a snapshot sent by a device. */
export function isSnapshot(s: unknown): s is Snapshot {
  const x = s as Snapshot
  return !!x && typeof x === 'object' && Array.isArray(x.o) && Array.isArray(x.a)
    && x.o.every((o) => typeof o?.id === 'string' && typeof o?.name === 'string' && Array.isArray(o.items) && o.items.every((i) => typeof i?.name === 'string' && typeof i?.qty === 'number' && typeof i?.price === 'number'))
    && x.a.every((a) => typeof a?.id === 'string' && typeof a?.price === 'number')
}

export const optionPrice = (o: SnapshotOption) => netTotal(o.items)

/** Stable customer-facing content, excluding organization settings and private fields. */
export function customerQuoteContent(value: unknown) {
  const q = value as Record<string, any>
  const shared = Array.isArray(q.o)
  const options = (shared ? q.o : q.options ?? []).map((option: Record<string, any>) => ({
    id: option.id, tier: option.tier ?? '', name: option.name ?? '', tagline: option.tagline ?? '',
    badge: option.badge ?? '', features: option.features ?? [], warranty: option.warranty ?? '',
    items: (option.items ?? []).map((item: Record<string, any>) => ({
      name: item.name ?? '', description: item.description, qty: item.qty, price: item.price, ...(item.discount ? { discount: item.discount } : {}),
    })),
  }))
  const addOns = (shared ? q.a : q.addOns ?? []).map((item: Record<string, any>) => ({
    id: item.id, name: item.name ?? '', description: item.description, price: item.price, selected: !!item.selected,
  }))
  const customer = shared ? q.c ?? {} : q.customer ?? {}
  return {
    v: q.v ?? 1,
    n: q.n ?? q.number,
    d: q.d ?? q.createdAt,
    c: { name: customer.name ?? '', address: customer.address ?? '' },
    t: q.t ?? q.title ?? '', note: q.note ?? '', si: hasDiscount(options) ? false : q.si ?? q.showItems ?? false,
    o: options, a: addOns,
  }
}
export const customerQuoteHash = (value: unknown) => sha256(stableStringify(customerQuoteContent(value)))

/** Reject empty or nonsensical work before a link can be sent or approved. */
export function snapshotProblem(s: Snapshot): string | null {
  if (s.si === true && hasDiscount(s.o)) return 'Discounted quotes require lump-sum pricing.'
  if (!s.o.length) return 'Add at least one option before sending.'
  for (const [index, option] of s.o.entries()) {
    const label = option.name?.trim() || option.tier?.trim() || `option ${index + 1}`
    if (!option.name?.trim()) return `Name the ${label} before sending.`
    if (!option.items.length) return `Add at least one line item to ${label} before sending.`
    for (const item of option.items) {
      if (!item.name.trim()) return `Name every line item in ${label} before sending.`
      if (!Number.isFinite(item.qty) || item.qty <= 0) return `Use a quantity greater than zero in ${label}.`
      if (!Number.isFinite(item.price) || item.price < 0) return `Negative prices aren't allowed in ${label}. Use Discount on the line item instead.`
      if (item.price > 1_000_000) return `A price in ${label} can't be more than $1,000,000.`
      const problem = discountProblem(item)
      if (problem) return problem
    }
  }
  if (s.a.some((item) => !Number.isFinite(item.price) || item.price < 0)) return 'Optional extras cannot have negative prices.'
  if (s.a.some((item) => item.price > 1_000_000)) return 'Optional extras cannot be more than $1,000,000.'
  return null
}

export function clientInfo(event: H3Event) {
  const fwd = getHeader(event, 'x-forwarded-for')?.split(',')[0]?.trim()
  return {
    ip: fwd || getHeader(event, 'x-real-ip') || event.node.req.socket?.remoteAddress || '',
    userAgent: (getHeader(event, 'user-agent') || '').slice(0, 400),
  }
}

/** Is the caller a signed-in member of this company? (Their views don't count.) */
export async function isTeamMember(event: H3Event, orgId: string) {
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return false
  const db = adminClient()
  const { data: { user } } = await db.auth.getUser(token)
  if (!user) return false
  const { data } = await db.from('members').select('active').eq('org_id', orgId).eq('user_id', user.id).maybeSingle()
  return !!data?.active
}
