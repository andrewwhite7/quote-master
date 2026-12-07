// Issue #121: the bracket / ORB / rollers items carry True Safe pricing, so a
// new company must not get them from the built-in seed. Existing companies get
// them from supabase/migrations/20261211120000_backfill_truesafe_bracket_items.sql.
import { describe, expect, it } from 'vitest'
import { seedCatalog } from '../../app/utils/seed'

describe('seed catalog', () => {
  it('has no True Safe bracket / ORB / rollers add-on items', () => {
    const names = seedCatalog().map((c) => c.name)
    for (const id of ['hw-orb', 'hw-bb-l', 'hw-bb-r', 'hw-tb', 'hw-roll-add']) {
      expect(seedCatalog().some((c) => c.id === id)).toBe(false)
    }
    expect(names.some((n) => /Opener Reinforcement Bracket|Bracket Replacement - Single|Rollers - Add-On/.test(n))).toBe(false)
  })
})
