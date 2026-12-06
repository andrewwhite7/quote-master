import { describe, expect, it } from 'vitest'
import { parseHcpPricebook, parseMoney } from '../../app/utils/hcpImport/pricebook'

const services = `Service Name,Description,Category,Price,Taxable,Service ID,Favorite Color
Fake Spring Swap,"Replace springs, fake only",Springs,"$1,234.50",No,SVC-001,blue
Fake Tune-Up,Lube & check,Maintenance,$89.99,Yes,SVC-002,red
Bad Price Job,,Misc,abc,No,SVC-003,green
`

const materials = `Material Name,Description,Category,Unit Price,Unit Cost,Taxable,Part Number,Unit of Measure
Fake Roller,Nylon roller,Hardware,$12.10,$4.05,Yes,FAKE-R1,each
Fake Cable,,Hardware,$0.30,,No,FAKE-C2,ft
`

describe('parseMoney', () => {
  it('is cents-safe', () => {
    expect(parseMoney('$1,234.50')).toBe(1234.5)
    expect(parseMoney('$0.30')).toBe(0.3)
    expect(parseMoney('19.99')).toBe(19.99)
    expect(parseMoney('(5.00)')).toBe(-5)
  })
  it('rejects junk', () => {
    for (const bad of ['', 'abc', '$', '1.234', '1,23', 'NaN', '1e5']) expect(parseMoney(bad)).toBeNull()
  })
})

describe('HCP services import', () => {
  const { items, warnings } = parseHcpPricebook(services)
  it('maps fields', () => {
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      kind: 'services', name: 'Fake Spring Swap', description: 'Replace springs, fake only',
      category: 'Springs', price: 1234.5, taxable: false, hcpId: 'SVC-001',
    })
    expect(items[1].taxable).toBe(true)
  })
  it('warns once on unknown columns and on bad money', () => {
    expect(warnings.filter(w => w.includes('unknown columns'))).toEqual(['Ignored unknown columns: Favorite Color.'])
    expect(warnings.some(w => w.includes('invalid price "abc"'))).toBe(true)
    expect(items[2].price).toBe(0)
    expect(items.every(i => !Number.isNaN(i.price))).toBe(true)
  })
})

describe('HCP materials import', () => {
  const { items, warnings } = parseHcpPricebook(materials)
  it('maps cost, sku and unit', () => {
    expect(warnings).toEqual([])
    expect(items[0]).toMatchObject({ kind: 'materials', price: 12.1, cost: 4.05, sku: 'FAKE-R1', unit: 'each', taxable: true })
    expect(items[1].cost).toBeUndefined()
    expect(items[1].price).toBe(0.3)
  })
})

describe('item ids', () => {
  it('are unique within and across parses', () => {
    const a = parseHcpPricebook(services).items
    const b = parseHcpPricebook(services).items
    const ids = [...a, ...b].map(i => i.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('edge cases', () => {
  it('handles empty input', () => {
    expect(parseHcpPricebook('').items).toEqual([])
  })
})
