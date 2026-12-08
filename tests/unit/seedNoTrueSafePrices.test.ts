// Issue #121: the bracket / ORB / rollers items carry True Safe pricing, so a
// new company must not get them from the built-in seed. Existing companies get
// them from supabase/migrations/20261211120000_backfill_truesafe_bracket_items.sql.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { seedCatalog } from '../../app/utils/seed'

describe('seed catalog', () => {
  it('has no True Safe bracket / ORB / rollers add-on items', () => {
    const catalog = seedCatalog()
    const names = catalog.map((c) => c.name)
    for (const id of ['hw-orb', 'hw-bb-l', 'hw-bb-r', 'hw-tb', 'hw-roll-add']) {
      expect(catalog.some((c) => c.id === id)).toBe(false)
    }
    expect(names.some((n) => /Opener Reinforcement Bracket|Bracket Replacement - Single|Rollers - Add-On/.test(n))).toBe(false)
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
