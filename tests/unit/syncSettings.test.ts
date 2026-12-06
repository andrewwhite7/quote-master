import { describe, expect, it } from 'vitest'
import { changedKeys, withoutKept } from '../../app/utils/sync'

describe('settings edited during a sync request', () => {
  it('finds a brand set for the first time (server has no brand yet)', () => {
    const before = { businessName: 'X' }
    const now = { businessName: 'X', brand: '#123456' }
    const kept = changedKeys(before, now)
    expect(kept).toEqual(['brand'])
    // The remote has no brand, so only the remote copy is applied to `now`
    // and the brand must still look unsaved.
    const applied = withoutKept(now, before, kept)
    expect(applied).toEqual({ businessName: 'X' })
    expect(JSON.stringify(applied)).not.toBe(JSON.stringify(now))
  })

  it('finds a logo first set during the request', () => {
    expect(changedKeys({}, { logo: 'data:image/png;base64,AA' })).toEqual(['logo'])
  })

  it('finds a changed existing key and restores the old value', () => {
    const before = { brand: '#000000', businessName: 'X' }
    const now = { brand: '#ffffff', businessName: 'X' }
    const kept = changedKeys(before, now)
    expect(kept).toEqual(['brand'])
    expect(withoutKept(now, before, kept)).toEqual(before)
  })

  it('finds a removed key', () => {
    expect(changedKeys({ logo: 'a' }, {})).toEqual(['logo'])
  })

  it('reports nothing when nothing changed', () => {
    expect(changedKeys({ brand: '#1' }, { brand: '#1' })).toEqual([])
  })
})
