import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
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
  it('rounds extra decimals half-up to the cent', () => {
    expect(parseMoney('0.125')).toBe(0.13)
    expect(parseMoney('1.005')).toBe(1.01)
    expect(parseMoney('12.3456')).toBe(12.35)
    expect(parseMoney('$1,234.5649')).toBe(1234.56)
    expect(parseMoney('0.999')).toBe(1)
  })
  it('rejects junk', () => {
    for (const bad of ['', 'abc', '$', '1,23', 'NaN', '1e5']) expect(parseMoney(bad)).toBeNull()
  })
})

describe('HCP services import', () => {
  const { items, warnings } = parseHcpPricebook(services)
  it('maps fields', () => {
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      kind: 'services', name: 'Fake Spring Swap', description: 'Replace springs, fake only',
      category: 'Springs', price: 1234.5, taxable: false, hcpId: 'SVC-001',
    })
    expect(items[1].taxable).toBe(true)
  })
  it('warns once on unknown columns and on bad money', () => {
    expect(warnings.filter(w => w.includes('unknown columns'))).toEqual(['Ignored unknown columns: Favorite Color.'])
    expect(warnings.some(w => w.includes('invalid price "abc"'))).toBe(true)
    expect(items.map(i => i.name)).not.toContain('Bad Price Job')
    expect(items).toHaveLength(2)
    expect(warnings.some(w => w.includes('row skipped'))).toBe(true)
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

describe('price rounding and bad prices', () => {
  const csv = 'Service Name,Price,Taxable\nA,0.125,No\nB,1.005,No\nC,12.3456,No\nD,abc,No\n'
  const { items, warnings } = parseHcpPricebook(csv)
  it('skips extra decimals instead of rounding, and never zeroes an unparseable price', () => {
    expect(items).toEqual([])
    expect(warnings.filter(w => w.includes('more than 2 decimal places'))).toHaveLength(3)
    expect(warnings.some(w => w.includes('rounded'))).toBe(false)
    expect(warnings.some(w => w.includes('"abc"') && w.includes('skipped'))).toBe(true)
  })
})

describe('real Housecall price book headers', () => {
  const csv = `industry,industry_uuid,category,subcategory_1,uuid,name,description,price,cost,taxable,unit_of_measure,task_code,online_booking_enabled
Fake Trade,ind-fake,Springs,Torsion,uuid-fake-1,Fake Spring Swap,Fake description only,"$1,234.50",10.00,false,each,FAKE-1,false
Fake Trade,ind-fake,Hardware,,uuid-fake-2,Fake Roller,Nylon roller,12.10,4.05,Yes,each,FAKE-2,true
Fake Trade,ind-fake,Hardware,,uuid-fake-3,Fake Cable,Short cable,0.30,,No,ft,FAKE-3,false
`
  const parsed = parseHcpPricebook(csv)
  it('maps uuid, task code, subcategory, and exact cents', () => {
    expect(parsed.unknownColumns).toEqual([])
    expect(parsed.items.map(i => ({
      name: i.name, hcpId: i.hcpId, sku: i.sku, category: i.category,
      priceCents: i.priceCents, costCents: i.costCents ?? null, unit: i.unit, taxable: i.taxable,
    }))).toEqual([
      { name: 'Fake Spring Swap', hcpId: 'uuid-fake-1', sku: 'FAKE-1', category: 'Springs / Torsion', priceCents: 123450, costCents: 1000, unit: 'each', taxable: false },
      { name: 'Fake Roller', hcpId: 'uuid-fake-2', sku: 'FAKE-2', category: 'Hardware', priceCents: 1210, costCents: 405, unit: 'each', taxable: true },
      { name: 'Fake Cable', hcpId: 'uuid-fake-3', sku: 'FAKE-3', category: 'Hardware', priceCents: 30, costCents: null, unit: 'ft', taxable: false },
    ])
    expect(parsed.warnings.some(w => w.includes('rounded') || w.includes('more than 2 decimal'))).toBe(false)
  })
})

describe('blank, missing and negative prices', () => {
  it('skips a row with a blank price and warns', () => {
    const { items, warnings } = parseHcpPricebook('Service Name,Price,Taxable\nA,,No\nB,5,No\n')
    expect(items.map(i => i.name)).toEqual(['B'])
    expect(warnings.some(w => w.includes('(A)') && w.includes('no price'))).toBe(true)
  })
  it('imports nothing and warns when there is no price column', () => {
    const { items, warnings } = parseHcpPricebook('Service Name,Taxable\nA,No\n')
    expect(items).toEqual([])
    expect(warnings.some(w => w.includes('prices were not found'))).toBe(true)
  })
  it('warns on negative price and cost but still imports', () => {
    const { items, warnings } = parseHcpPricebook('Material Name,Unit Price,Unit Cost,Taxable\nA,(5.00),-3,No\n')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ price: -5, cost: -3 })
    expect(warnings.some(w => w.includes('negative price'))).toBe(true)
    expect(warnings.some(w => w.includes('negative cost'))).toBe(true)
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

describe('realistic services export fixture', () => {
  it('imports real HCP service headers and lists only truly unknown columns', () => {
    const parsed = parseHcpPricebook('\uFEFF' + readFileSync('tests/fixtures/hcp/pricebook-services.csv', 'utf8'))
    expect(parsed.unknownColumns).toEqual(['Favorite Color'])
    expect(parsed.items.map(i => i.name)).toEqual(['Fake Spring Swap', 'Fake Roller'])
    expect(parsed.items[0]!.priceCents).toBe(123450)
  })
})
