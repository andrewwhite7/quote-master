import { describe, it, expect } from 'vitest'
import { addonChips, autoOptionName, nextOptionName, isDuplicateChipTap } from '../../app/utils/quickAddons'
import type { CatalogItem, LineItem } from '../../app/utils/types'

const cat: CatalogItem[] = [
  { id: 'a', category: 'Hardware', name: 'ORB', price: 20, cost: 5 },
  { id: 'b', category: 'Hardware', name: 'Rollers (set of 10)', price: 60 },
  { id: 'c', category: 'Hardware', name: 'Left Bottom Bracket', price: 40 },
  { id: 'd', category: 'Hardware', name: 'Left Bottom Bracket - with warranty', price: 55, warranty: '1-year' },
  { id: 'e', category: 'Hardware', name: 'Cables', price: 70, variants: [{ id: 'p', name: 'Pair', price: 70 }, { id: 's', name: 'Single', price: 40 }] },
  { id: 'f', category: 'Springs', name: 'High-Cycle Springs', price: 1149 },
]
const line = (id: string, name: string, catalogId?: string): LineItem => ({ id, name, qty: 1, price: 1, catalogId })

describe('addonChips', () => {
  it('only offers presets the pricebook backs', () => {
    expect(addonChips(cat).map((c) => c.item.id)).toEqual(['c', 'd', 'a', 'b', 'e', 'e'])
  })
  it('hides everything for an empty book', () => expect(addonChips([])).toEqual([]))
  it('keeps warranty variants as their own chip', () => {
    expect(addonChips(cat).filter((c) => c.warranty).map((c) => c.item.id)).toEqual(['d'])
  })
  it('makes one chip per variant', () => {
    expect(addonChips(cat).filter((c) => c.item.id === 'e').map((c) => c.variantId)).toEqual(['p', 's'])
  })
})

describe('autoOptionName', () => {
  it('joins short labels', () => {
    expect(autoOptionName([line('1', 'ORB', 'a'), line('2', 'Rollers (set of 10)', 'b')], cat)).toBe('ORB + Rollers')
  })
  it('names a springs and cables option', () => {
    expect(autoOptionName([line('1', 'High-Cycle Springs - Pair', 'f'), line('2', 'Cables - Pair', 'e')], cat)).toBe('High-Cycle Springs + Cables')
  })
  it('dedupes a warranty variant with its plain twin', () => {
    expect(autoOptionName([line('1', 'Left Bottom Bracket', 'c'), line('2', 'Left Bottom Bracket - with warranty', 'd')], cat)).toBe('Left Bottom Bracket')
  })
  it('summarizes long lists', () => {
    const ls = ['ORB', 'Rollers', 'Cables', 'Drums'].map((n, i) => line(String(i), n))
    expect(autoOptionName(ls)).toBe('ORB + Rollers + 2 more')
  })
  it('is empty with no items', () => expect(autoOptionName([])).toBe(''))
})

describe('nextOptionName', () => {
  const a = [line('1', 'ORB', 'a')]
  const ab = [...a, line('2', 'Rollers', 'b')]
  it('fills a blank name', () => expect(nextOptionName('', [], a, cat)).toBe('ORB'))
  it('follows its own generated name', () => expect(nextOptionName('ORB', a, ab, cat)).toBe('ORB + Rollers'))
  it('never overwrites a typed name', () => expect(nextOptionName('Protect', a, ab, cat)).toBe('Protect'))
})

describe('isDuplicateChipTap', () => {
  const last = { key: 'e:p', at: 10_000 }
  it('blocks the same chip within a second', () => {
    expect(isDuplicateChipTap(last, 'e:p', 10_300)).toBe(true)
    expect(isDuplicateChipTap(last, 'e:p', 10_999)).toBe(true)
  })
  it('allows the same chip after a second', () => {
    expect(isDuplicateChipTap(last, 'e:p', 11_000)).toBe(false)
  })
  it('allows a different chip or variant right away', () => {
    expect(isDuplicateChipTap(last, 'e:s', 10_100)).toBe(false)
    expect(isDuplicateChipTap(last, 'a:', 10_100)).toBe(false)
  })
  it('allows the first tap', () => {
    expect(isDuplicateChipTap(null, 'a:', 1)).toBe(false)
  })
})

describe('auto name after remove then undo', () => {
  it('recomputes on remove and again on undo, but never touches a typed name', async () => {
    const { restoreLine } = await import('../../app/utils/lineUndo')
    const mk = (id: string, name: string) => ({ id, name, qty: 1, price: 1 })
    const items = [mk('a', 'Springs'), mk('b', 'ORB')]
    let name = nextOptionName('', [], items)
    expect(name).toBe('Springs + ORB')

    let before = [...items]
    const [gone] = items.splice(1, 1)
    name = nextOptionName(name, before, items)
    expect(name).toBe('Springs')

    before = [...items]
    expect(restoreLine(items, gone!, 1)).toBe(true)
    name = nextOptionName(name, before, items)
    expect(name).toBe('Springs + ORB')

    // Hand-edited name survives remove and undo.
    let typed = 'Spring special'
    before = [...items]
    const [g2] = items.splice(1, 1)
    typed = nextOptionName(typed, before, items)
    before = [...items]
    restoreLine(items, g2!, 1)
    typed = nextOptionName(typed, before, items)
    expect(typed).toBe('Spring special')
  })
})

describe('addonChips with tiered rollers', () => {
  const tier = (id: string, name: string): CatalogItem => ({ id, category: 'Rollers', name, price: 1, variants: [{ id: 'add-on', name: 'Add-On', price: 1 }, { id: 'standalone', name: 'Standalone', price: 2 }] })
  it('makes one Rollers chip, not one per tier and variant', () => {
    const chips = addonChips([tier('g', 'Rollers - Good'), tier('b', 'Rollers - Better'), tier('x', 'Rollers - Best')])
    expect(chips.map((c) => [c.item.id, c.variantId])).toEqual([['g', 'add-on']])
  })
})
