import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { starterCatalog } from '../../app/utils/starter'

// Issue #121: bracket / ORB / rollers prices belong to True Safe. A new
// self-serve company must not get them from the starter pricebook.
describe('starter catalog', () => {
  it('carries no priced roller or hardware items', () => {
    const catalog = starterCatalog()
    for (const c of catalog.filter(x => ['Rollers', 'Hardware'].includes(x.category))) {
      expect(c.price).toBe(0)
      expect(c.starter).toBe(true)
      expect(c.variants?.every(v => v.price === 0) ?? true).toBe(true)
    }
    expect(catalog.some(c => c.price > 0 || c.variants?.some(v => v.price > 0))).toBe(false)
  })
})

describe('backfill migration rollers guard', () => {
  const sql = readFileSync('supabase/migrations/20261211120000_backfill_truesafe_bracket_items.sql', 'utf8')

  it('uses the dash-agnostic patterns and leaves cost blank', () => {
    expect(sql).toContain("lower(c.data ->> 'name') ~ 'roller'")
    expect(sql).toContain("lower(c.data ->> 'name') ~ 'add.?on'")
    expect(sql).not.toContain('"cost"')
  })

  // Same patterns as the migration (Postgres ~ and JS regex agree on these).
  const skips = (name: string) => /roller/.test(name.toLowerCase()) && /add.?on/.test(name.toLowerCase())

  it.each([
    'Premium Roller Replacement - Add-On',
    'Premium Roller Replacement – Add-On', // en dash
    'Premium Roller Replacement — Add—On', // em dash inside Add-On
    'Premium Roller Replacement – Add–On', // en dash inside Add-On
    'Premium Roller Replacement Add On',
    'Rollers AddOn',
  ])('skips %s', (name) => {
    expect(skips(name)).toBe(true)
  })

  it('does not skip unrelated items', () => {
    expect(skips('Spring Replacement')).toBe(false)
    expect(skips('Roller Replacement')).toBe(false)
  })
})
