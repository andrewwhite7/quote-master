import { describe, expect, it } from 'vitest'
import { appendPick, catalogChoices, filterChoices, lineForChoice, type PickGate } from '../../app/utils/draftPick'
import type { CatalogItem } from '../../app/utils/types'

const catalog: CatalogItem[] = [
  { id: 'after-hours', category: 'Service', name: 'After-Hours Service', price: 125 },
  {
    id: 'spr-1', category: 'Springs', name: 'Standard Springs', price: 799,
    variants: [{ id: 'pair', name: 'Pair', price: 799 }, { id: 'single', name: 'Single', price: 699 }],
  },
  { id: 'fake-spring', category: 'Springs', name: 'Fake Spring Standard', price: 100 },
]

describe('draft price book picker', () => {
  it('picks a non-first item from a filtered list by id, and copies that option price', () => {
    const filtered = filterChoices(catalogChoices(catalog), 'spring')
    expect(filtered.map(choice => choice.label)).toEqual([
      'Standard Springs - Pair',
      'Standard Springs - Single',
      'Fake Spring Standard',
    ])
    const picked = filtered[1]!
    expect(picked.label).not.toBe(filtered[0]!.label)
    // The first filtered row is not the first catalog row.
    expect(catalog[0]!.name).toBe('After-Hours Service')
    expect(filtered[0]!.label).toBe('Standard Springs - Pair')

    const line = lineForChoice(catalog, picked.key)
    expect(line).toMatchObject({
      catalogId: 'spr-1',
      variantId: 'single',
      name: 'Standard Springs - Single',
      price: 699,
    })
    expect(line!.price).toBe(catalog[1]!.variants![1]!.price)
    expect(lineForChoice(catalog, '1')).toBeUndefined()
    expect(lineForChoice(catalog, 'after-hours')!.name).toBe('After-Hours Service')
    expect(lineForChoice(catalog, 'after-hours')!.price).toBe(125)
  })

  it('adds one line per pick, and ignores the change event firing again', () => {
    const lines = []
    const gate: PickGate = { key: '', at: 0 }
    const key = catalogChoices(catalog).find(choice => choice.label === 'Standard Springs - Single')!.key
    expect(appendPick(lines, catalog, key, gate, 1_000, 'line-1')).toBe(true)
    expect(appendPick(lines, catalog, key, gate, 1_000, 'line-2')).toBe(false)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ name: 'Standard Springs - Single', price: 699, catalogId: 'spr-1', variantId: 'single' })
    expect(lines[0]!.price).toBe(699)
    expect(appendPick(lines, catalog, key, gate, 1_500, 'line-3')).toBe(true)
    expect(lines).toHaveLength(2)
  })
})
