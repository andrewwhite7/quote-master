import { describe, expect, it, vi } from 'vitest'
import { mergeRecentPick, parseRecentPicks, recentPicksKey, useRecentPicks } from '../../app/composables/useRecentPicks'

describe('mergeRecentPick', () => {
  it('puts the newest pick first', () => {
    expect(mergeRecentPick(['a', 'b'], 'c')).toEqual(['c', 'a', 'b'])
  })

  it('moves an existing pick to the front instead of duplicating it', () => {
    expect(mergeRecentPick(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b'])
  })

  it('caps the stored list', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `item-${i}`)
    const merged = mergeRecentPick(ids, 'new')
    expect(merged[0]).toBe('new')
    expect(merged.length).toBe(10)
  })
})

describe('parseRecentPicks', () => {
  it('returns [] for missing or broken values', () => {
    expect(parseRecentPicks(null)).toEqual([])
    expect(parseRecentPicks('not json')).toEqual([])
    expect(parseRecentPicks('{"a":1}')).toEqual([])
  })

  it('keeps only string ids, deduped, in stored order', () => {
    expect(parseRecentPicks('["a", 5, "b", "a", "", null]')).toEqual(['a', 'b'])
  })
})

describe('useRecentPicks', () => {
  it('records picks per company and reads them back newest first', () => {
    const mem = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, String(v)) },
      removeItem: (k: string) => { mem.delete(k) },
    })
    vi.stubGlobal('useSession', () => ({ session: { member: { orgId: 'org-1' } } }))

    const { recentIds, recordPick } = useRecentPicks()
    expect(recentIds()).toEqual([])
    recordPick('springs')
    recordPick('rollers')
    recordPick('springs')
    expect(recentIds()).toEqual(['springs', 'rollers'])
    expect(mem.has(recentPicksKey('org-1'))).toBe(true)

    vi.unstubAllGlobals()
  })
})
