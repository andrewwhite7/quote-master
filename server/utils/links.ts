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
      if (k === 'cost') continue
      out[k] = stripPrivate(x)
    }
    return out
  }
  return v
}

export interface SnapshotOption { id: string, tier?: string, name: string, items: Array<{ qty: number, price: number }> }
export interface Snapshot { n: number, o: SnapshotOption[], a: Array<{ id: string, name: string, price: number }>, c?: { name?: string } }

/** Minimal shape check of a snapshot sent by a device. */
export function isSnapshot(s: unknown): s is Snapshot {
  const x = s as Snapshot
  return !!x && typeof x === 'object' && Array.isArray(x.o) && Array.isArray(x.a)
    && x.o.every((o) => typeof o?.id === 'string' && Array.isArray(o.items) && o.items.every((i) => typeof i?.qty === 'number' && typeof i?.price === 'number'))
    && x.a.every((a) => typeof a?.id === 'string' && typeof a?.price === 'number')
}

export const optionPrice = (o: SnapshotOption) => o.items.reduce((s, i) => s + i.qty * i.price, 0)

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
