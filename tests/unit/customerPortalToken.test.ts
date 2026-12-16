import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  PORTAL_TTL_MS,
  allowPortalLookup,
  mintPortalLink,
  portalAccessOk,
  portalInvoiceFacts,
  portalTokenHash,
  portalWarrantyFacts,
  resetPortalLookups,
  signPortalToken,
  timingSafeHex,
  tokenForRow,
  verifyPortalToken,
  type PortalLinkRow,
} from '../../server/utils/customerPortal'

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CUSTOMER = 'cust-a'
const SECRET = 'test-portal-secret'
const NOW = new Date('2026-06-01T12:00:00.000Z')

function rowFor(minted: ReturnType<typeof mintPortalLink>, patch: Partial<PortalLinkRow> = {}): PortalLinkRow {
  return {
    org_id: ORG,
    customer_id: CUSTOMER,
    token_hash: minted.tokenHash,
    nonce: minted.nonce,
    expires_at: minted.expiresAt,
    revoked_at: null,
    ...patch,
  }
}

describe('portal token', () => {
  it('signs a 32-byte nonce and verifies the same company and customer', () => {
    const minted = mintPortalLink(ORG, CUSTOMER, SECRET, NOW)
    expect(Buffer.from(minted.nonce, 'base64url')).toHaveLength(32)
    expect(minted.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(minted.tokenHash).not.toContain(minted.token)
    expect(verifyPortalToken(minted.token, SECRET)).toEqual(minted.claims)
    expect(portalAccessOk(minted.token, rowFor(minted), SECRET, NOW)).toBe(true)
    expect(tokenForRow(rowFor(minted), SECRET)).toBe(minted.token)
  })

  it('rejects a tampered signature, a tampered payload, and a different secret', () => {
    const minted = mintPortalLink(ORG, CUSTOMER, SECRET, NOW)
    const cut = minted.token.lastIndexOf('~')
    const payload = minted.token.slice(0, cut)
    const sig = minted.token.slice(cut + 1)
    const flipped = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`
    expect(verifyPortalToken(`${payload}~${flipped}`, SECRET)).toBeNull()
    const badPayload = `${payload[0] === 'A' ? 'B' : 'A'}${payload.slice(1)}`
    expect(verifyPortalToken(`${badPayload}~${sig}`, SECRET)).toBeNull()
    expect(verifyPortalToken(minted.token, 'other-secret')).toBeNull()
    expect(portalAccessOk(minted.token, rowFor(minted), 'other-secret', NOW)).toBe(false)
  })

  it('rejects a customer id or company that is not the signed one', () => {
    const minted = mintPortalLink(ORG, CUSTOMER, SECRET, NOW)
    const weird = signPortalToken({ ...minted.claims, c: 'not a customer' }, SECRET)
    expect(verifyPortalToken(weird, SECRET)).toBeNull()
    expect(portalAccessOk(minted.token, rowFor(minted, { customer_id: 'cust-b' }), SECRET, NOW)).toBe(false)
    expect(portalAccessOk(minted.token, rowFor(minted, { org_id: OTHER }), SECRET, NOW)).toBe(false)
  })

  it('rejects an expired token and a revoked row', () => {
    const minted = mintPortalLink(ORG, CUSTOMER, SECRET, NOW)
    const row = rowFor(minted)
    expect(verifyPortalToken(minted.token, SECRET)?.o).toBe(ORG)
    expect(portalAccessOk(minted.token, row, SECRET, new Date(NOW.getTime() + PORTAL_TTL_MS))).toBe(false)
    expect(portalAccessOk(minted.token, row, SECRET, new Date(NOW.getTime() + PORTAL_TTL_MS + 1000))).toBe(false)
    expect(portalAccessOk(minted.token, { ...row, revoked_at: NOW.toISOString() }, SECRET, NOW)).toBe(false)
  })

  it('stops matching after the link is replaced', () => {
    const first = mintPortalLink(ORG, CUSTOMER, SECRET, NOW)
    const second = mintPortalLink(ORG, CUSTOMER, SECRET, NOW)
    expect(first.token).not.toBe(second.token)
    expect(portalTokenHash(first.token)).not.toBe(second.tokenHash)
    expect(portalAccessOk(first.token, rowFor(second), SECRET, NOW)).toBe(false)
    expect(portalAccessOk(second.token, rowFor(second), SECRET, NOW)).toBe(true)
  })

  it('compares hashes without throwing when the lengths differ', () => {
    expect(timingSafeHex('abc', 'abcd')).toBe(false)
    expect(timingSafeHex('abcd', 'abcd')).toBe(true)
    expect(portalAccessOk('nope', null, SECRET, NOW)).toBe(false)
    expect(verifyPortalToken('', SECRET)).toBeNull()
  })
})

describe('portal invoice facts', () => {
  it('reports a part payment as paid so far and still due, and paid when the balance is zero', () => {
    expect(portalInvoiceFacts({
      total: 200,
      payments: [{ id: 'p1', amount: 50, at: '2026-06-01T00:00:00.000Z', method: 'card' }],
    })).toEqual({ amount: 200, amount_paid: 50, balance_due: 150, status: 'partial' })
    expect(portalInvoiceFacts({
      total: 200,
      payments: [{ id: 'p1', amount: 200, at: '2026-06-01T00:00:00.000Z', method: 'card' }],
    })).toEqual({ amount: 200, amount_paid: 200, balance_due: 0, status: 'paid' })
    expect(portalInvoiceFacts({ total: 80 })).toEqual({ amount: 80, amount_paid: 0, balance_due: 80, status: 'unpaid' })
  })
})

describe('portal warranty facts', () => {
  it('marks a voided record and its parts Voided, and an ended part Expired', () => {
    const voided = portalWarrantyFacts({
      optionName: 'Spring warranty',
      startDate: '2026-06-01',
      voidedAt: '2026-07-01T00:00:00.000Z',
      components: [{ label: 'Springs', category: 'springs', termMonths: 60, lifetime: false, expiresAt: '2031-06-01', coverage: 'covered' }],
    })
    expect(voided.status).toBe('Voided')
    expect(voided.components).toEqual([{ label: 'Springs', status: 'Voided' }])
    const expired = portalWarrantyFacts({
      optionName: 'Old springs',
      startDate: '2020-01-01',
      components: [{ label: 'Springs', category: 'springs', termMonths: 12, lifetime: false, expiresAt: '2021-01-01', coverage: 'covered' }],
    })
    expect(expired.status).toBe('Expired')
    expect(expired.components[0]?.status).toBe('Expired')
  })
})

describe('portal lookup limit', () => {
  it('caps one address and still allows another', () => {
    resetPortalLookups()
    const start = 1_700_000_000_000
    for (let i = 0; i < 40; i++) expect(allowPortalLookup('203.0.113.5', start + i)).toBe(true)
    expect(allowPortalLookup('203.0.113.5', start + 41)).toBe(false)
    expect(allowPortalLookup('203.0.113.6', start + 41)).toBe(true)
    expect(allowPortalLookup('203.0.113.5', start + 61_000)).toBe(true)
    resetPortalLookups()
  })
})

describe('portal link migration', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20261216030000_customer_portal_links.sql', import.meta.url), 'utf8')

  it('stores a hash, expires, and revokes, with owner/admin read and no anon access', () => {
    expect(sql).toContain('org_id')
    expect(sql).toContain('customer_id')
    expect(sql).toContain('token_hash')
    expect(sql).toContain('expires_at')
    expect(sql).toContain('revoked_at')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain("in ('owner', 'admin')")
    expect(sql).toMatch(/revoke all on public\.customer_portal_links from anon/i)
    expect(sql).toMatch(/revoke insert, update, delete on public\.customer_portal_links from authenticated/i)
    expect(sql).toMatch(/revoke truncate on public\.customer_portal_links from anon, authenticated/i)
    expect(sql).not.toMatch(/security definer/i)
    expect(sql).not.toMatch(/drop policy/i)
    expect(sql).toContain('customer_portal_links_token_hash_idx')
  })
})
