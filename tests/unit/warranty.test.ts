import { describe, expect, it } from 'vitest'
import type { CatalogItem, Job, LineItem, Quote, QuoteOption } from '../../app/utils/types'
import {
  addMonthsDayKey, buildComponents, buildWarrantyRecord, componentStatus, ensureWarrantyRecord,
  mapLineCategories, parseWarrantyText, recordStatus, retimeComponent, searchWarranties, termsForOption,
} from '../../app/utils/warranty'
import { seedCatalog } from '../../app/utils/seed'

const catalog: CatalogItem[] = seedCatalog()
const START = '2026-12-04'

let n = 0
const line = (name: string, extra: Partial<LineItem> = {}): LineItem =>
  ({ id: `li-${++n}`, name, qty: 1, price: 0, ...extra })
const option = (name: string, items: LineItem[], warranty = ''): QuoteOption =>
  ({ id: `opt-${name}`, tier: '', name, features: [], warranty, items })
const job = (items: LineItem[], extra: Partial<Job> = {}): Job => ({
  id: 'job-1', createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T16:00:00.000Z',
  status: 'completed', customer: { name: 'Test Person', phone: '469-555-0100', email: '', address: '1 Main St' },
  serviceAddress: '1 Main St', description: '', items, scheduledDate: '', arrivalWindow: '',
  assigneeId: '', assigneeName: '', completedAt: '2026-12-04T16:00:00.000Z', ...extra,
})
const quoteFor = (opt: QuoteOption, jobId = 'job-1'): Quote => ({
  id: 'q-1', number: 1001, status: 'approved', createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z',
  customer: { name: 'Test Person', phone: '', email: '', address: '' }, title: 'Spring Replacement', note: '',
  options: [opt], addOns: [], showItems: true,
  approval: { optionId: opt.id, addOnIds: [], total: 0, signedName: 'Test Person', at: '2026-12-03T01:00:00.000Z' },
})
const byCategory = (items: LineItem[], opt?: QuoteOption) =>
  Object.fromEntries(buildComponents({ items, option: opt, catalog, startDate: START }).components.map((c) => [c.category, c]))

describe('the Dec 4 ladder', () => {
  it('Single Spring Replacement: springs 2 years', () => {
    const opt = option('Single Spring Replacement', [line('Standard Springs', { catalogId: 'spr-1', variantId: 'single' })], '2-year parts & labor warranty')
    const c = byCategory(opt.items, opt)
    expect(Object.keys(c)).toEqual(['springs'])
    expect(c.springs).toMatchObject({ termMonths: 24, lifetime: false, expiresAt: '2028-12-04', coverage: 'covered' })
  })

  it('Standard Spring Pair: springs 2 years', () => {
    const opt = option('Standard Spring Pair', [line('Standard Springs', { catalogId: 'spr-1', variantId: 'pair' })])
    expect(byCategory(opt.items, opt).springs).toMatchObject({ termMonths: 24, expiresAt: '2028-12-04' })
  })

  it('High-Cycle Spring Pair: springs 5 years, and bullets are never parsed for parts', () => {
    const opt = option('High-Cycle Spring Pair', [line('High-Cycle Springs', { catalogId: 'spr-2', variantId: 'pair' })], '5-year spring warranty')
    opt.features = ['New lift cables and cable drums', 'A new center bearing']
    const c = byCategory(opt.items, opt)
    expect(Object.keys(c)).toEqual(['springs'])
    expect(c.springs).toMatchObject({ termMonths: 60, expiresAt: '2031-12-04' })
  })

  it('System Refresh: springs and every part 5 years', () => {
    const opt = option('System Refresh', [
      line('High-Cycle Springs', { catalogId: 'spr-2', variantId: 'pair' }),
      line('Premium Roller Add-On'),
      line('Lift Cables (Pair)'),
      line('Cable Drums (Pair)'),
      line('End Bearing Plate'),
      line('Garage Door Tune-Up (Add-On)', { catalogId: 'tune-add' }),
    ])
    const c = byCategory(opt.items, opt)
    for (const cat of ['springs', 'rollers', 'cables', 'drums', 'bearings']) {
      expect(c[cat], cat).toMatchObject({ termMonths: 60, expiresAt: '2031-12-04', coverage: 'covered' })
    }
    expect(Object.keys(c)).toHaveLength(5)
  })

  it('Premium Spring Renewal: lifetime springs and rollers, parts 5 years', () => {
    const opt = option('Premium Spring Renewal', [
      line('Lifetime DuraMaster Springs', { catalogId: 'spr-3', variantId: 'pair' }),
      line('Premium Roller Add-On'),
      line('Lift Cables (Pair)'),
      line('Cable Drums (Pair)'),
      line('Bearing Kit – All 3'),
    ])
    const c = byCategory(opt.items, opt)
    expect(c.springs).toMatchObject({ termMonths: null, lifetime: true, expiresAt: null })
    expect(c.rollers).toMatchObject({ termMonths: null, lifetime: true, expiresAt: null })
    for (const cat of ['cables', 'drums', 'bearings']) expect(c[cat], cat).toMatchObject({ termMonths: 60, expiresAt: '2031-12-04' })
  })

  it('Ultimate Quiet Rebuild: lifetime springs and rollers, everything else 10 years', () => {
    const opt = option('Ultimate Quiet Rebuild', [
      line('Lifetime DuraMaster Springs', { catalogId: 'spr-3', variantId: 'pair' }),
      line('Precision Bearing Roller Set'),
      line('Quiet Hinge Kit Installed'),
      line('Heavy-Duty Flanged End Bearing Plates (Pair)'),
      line('Sealed Center Bearing'),
      line('Stainless Steel Lift Cables (Pair)'),
      line('Torsion Tube/Shaft'),
    ])
    const c = byCategory(opt.items, opt)
    expect(c.springs).toMatchObject({ termMonths: null, lifetime: true, expiresAt: null })
    expect(c.rollers).toMatchObject({ termMonths: null, lifetime: true, expiresAt: null })
    expect(c.rollers!.label).toBe('Precision Bearing Roller Set')
    for (const cat of ['hinges', 'bearings', 'cables', 'tube']) {
      expect(c[cat], cat).toMatchObject({ termMonths: 120, expiresAt: '2036-12-04' })
    }
    expect(Object.keys(c)).toHaveLength(6)
  })

  it('Lifetime Springs Only: lifetime springs, nothing else', () => {
    const opt = option('Lifetime Springs Only', [line('Lifetime DuraMaster Springs', { catalogId: 'spr-3', variantId: 'pair' })], 'Lifetime spring warranty')
    const c = byCategory(opt.items, opt)
    expect(Object.keys(c)).toEqual(['springs'])
    expect(c.springs).toMatchObject({ termMonths: null, lifetime: true, expiresAt: null })
  })
})

describe('add-ons, exceptions and mapping', () => {
  it('add-ons on a springs-only option inherit the springs term', () => {
    const opt = option('Single Spring Replacement', [
      line('Standard Springs', { catalogId: 'spr-1', variantId: 'single' }),
      line('Premium Roller Add-On'),
      line('Lift Cables (Pair)'),
    ])
    const c = byCategory(opt.items, opt)
    expect(c.rollers).toMatchObject({ termMonths: 24, expiresAt: '2028-12-04' })
    expect(c.cables).toMatchObject({ termMonths: 24, expiresAt: '2028-12-04' })
  })

  it('a strut is sold with no warranty, standalone and inside a package', () => {
    expect(byCategory([line('Strut — 16 ft')]).strut).toMatchObject({ coverage: 'none' })
    const opt = option('System Refresh', [
      line('High-Cycle Springs', { catalogId: 'spr-2' }),
      line('Strut — 16 ft'),
    ])
    const c = byCategory(opt.items, opt)
    expect(c.strut).toMatchObject({ coverage: 'none' })
    expect(componentStatus(c.strut!, START)).toBe('none')
    expect(c.springs).toMatchObject({ termMonths: 60 })
  })

  it('an opener is manufacturer coverage with no invented dates; its labor makes no component', () => {
    const c = byCategory([
      line('Opener - LiftMaster 6580L', { catalogId: 'opn-6580l' }),
      line('Opener Install Labor', { catalogId: 'opn-lab' }),
    ])
    expect(Object.keys(c)).toEqual(['opener'])
    expect(c.opener).toMatchObject({ coverage: 'manufacturer', termMonths: null, lifetime: false, expiresAt: null })
    expect(componentStatus(c.opener!, START)).toBe('manufacturer')
  })

  it('labor, diagnostics and tune-ups install nothing warrantable', () => {
    const { components } = buildComponents({
      items: [
        line('Service Call / Diagnostic', { catalogId: 'diag' }),
        line('Garage Door Tune-Up', { catalogId: 'tune-std' }),
        line('Cable and Drum Labor', { catalogId: 'hw-cd' }),
        line('Bearing Labor', { catalogId: 'hw-br' }),
      ],
      catalog, startDate: START,
    })
    expect(components).toEqual([])
    expect(mapLineCategories({ name: 'Cable and Drum Labor', catalogId: 'hw-cd' })).toEqual([])
  })

  it('the cables+drums bundle yields two components; a drums line named "Cable Drums" yields one', () => {
    expect(mapLineCategories({ name: 'Cables + Drums Bundle' })).toEqual(['cables', 'drums'])
    expect(mapLineCategories({ name: 'Cable Drums (Pair)' })).toEqual(['drums'])
    expect(mapLineCategories({ name: 'Stainless Steel Lift Cables (Pair)' })).toEqual(['cables'])
  })

  it('a door with no configured term is recorded as no-warranty, never invented', () => {
    const c = byCategory([line('Garage Door 16x7', { catalogId: 'door-16x7' }), line('Door Install Labor - 16x7 Double', { catalogId: 'door-lab' })])
    expect(c.door).toMatchObject({ coverage: 'none' })
    expect(c.door!.notes).toContain('verify')
  })

  it('standalone spring items take their term from the pricebook warranty text', () => {
    const c = byCategory([line('High-Cycle Springs', { catalogId: 'spr-2', variantId: 'pair' })])
    expect(c.springs).toMatchObject({ termMonths: 60, expiresAt: '2031-12-04' })
  })

  it('an unknown part on a quote-less job gets the default term, flagged to verify', () => {
    const c = byCategory([line('Lift Cables (Pair)')])
    expect(c.cables).toMatchObject({ termMonths: 24 })
    expect(c.cables!.notes).toContain('verify')
  })
})

describe('terms and dates', () => {
  it('parses warranty text', () => {
    expect(parseWarrantyText('Lifetime spring warranty')).toEqual({ months: null })
    expect(parseWarrantyText('5-year spring warranty')).toEqual({ months: 60 })
    expect(parseWarrantyText('2-year parts & labor warranty')).toEqual({ months: 24 })
    expect(parseWarrantyText('18 months parts')).toEqual({ months: 18 })
    expect(parseWarrantyText('')).toBeUndefined()
    expect(parseWarrantyText(undefined)).toBeUndefined()
  })

  it('an option name match wins over its warranty text', () => {
    const opt = option('Premium Spring Renewal', [], '2-year parts & labor warranty')
    expect(termsForOption(opt)).toMatchObject({ springs: null, rollers: null, parts: 60 })
  })

  it('adds months across month lengths and leap years', () => {
    expect(addMonthsDayKey('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonthsDayKey('2024-02-29', 12)).toBe('2025-02-28')
    expect(addMonthsDayKey('2026-12-04', 24)).toBe('2028-12-04')
    expect(addMonthsDayKey('2026-12-04', 120)).toBe('2036-12-04')
  })

  it('coverage runs through the expiry date; expiring means within 90 days', () => {
    const c = byCategory([line('Standard Springs', { catalogId: 'spr-1' })]).springs!
    expect(c.expiresAt).toBe('2028-12-04')
    expect(componentStatus(c, '2028-09-04')).toBe('covered')
    expect(componentStatus(c, '2028-09-05')).toBe('expiring')
    expect(componentStatus(c, '2028-12-04')).toBe('expiring')
    expect(componentStatus(c, '2028-12-05')).toBe('expired')
  })

  it('the manual override: re-timing to 3 years moves the expiry (the Suresh shape)', () => {
    const opt = option('Single Spring Replacement', [
      line('Standard Springs', { catalogId: 'spr-1', variantId: 'single' }),
      line('Premium Roller Add-On'),
      line('Lift Cables (Pair)'),
    ])
    const { components } = buildComponents({ items: opt.items, option: opt, catalog, startDate: START })
    for (const c of components) expect(c.termMonths).toBe(24)
    const edited = components.map((c) => retimeComponent(c, 36, START))
    for (const c of edited) expect(c).toMatchObject({ termMonths: 36, lifetime: false, expiresAt: '2029-12-04' })
    const lifetime = retimeComponent(edited[0]!, null, START)
    expect(lifetime).toMatchObject({ termMonths: null, lifetime: true, expiresAt: null })
  })
})

describe('record generation', () => {
  const premium = () => option('Premium Spring Renewal', [
    line('Lifetime DuraMaster Springs', { catalogId: 'spr-3', variantId: 'pair' }),
    line('Lift Cables (Pair)'),
  ])

  it('builds one record per job with a deterministic id and the completion date as start', () => {
    const opt = premium()
    const j = job(opt.items, { quoteId: 'q-1', equipmentId: 'eq-1' })
    const rec = buildWarrantyRecord(j, quoteFor(opt), catalog, '2026-12-04T17:00:00.000Z')!
    expect(rec.id).toBe('w_job-1')
    expect(rec.source).toBe('job')
    expect(rec.startDate).toBe('2026-12-04')
    expect(rec.optionName).toBe('Premium Spring Renewal')
    expect(rec.components.map((c) => c.category)).toEqual(['springs', 'cables'])
    expect(rec.components[0]).toMatchObject({ lifetime: true, expiresAt: null })
  })

  it('falls back to the job updatedAt date when completedAt is missing (pre-feature jobs)', () => {
    const opt = premium()
    const j = job(opt.items, { quoteId: 'q-1', completedAt: undefined, updatedAt: '2026-11-20T10:00:00.000Z' })
    expect(buildWarrantyRecord(j, quoteFor(opt), catalog, '2026-12-04T00:00:00.000Z')!.startDate).toBe('2026-11-20')
  })

  it('a diagnostic-only job generates no record', () => {
    const j = job([line('Service Call / Diagnostic', { catalogId: 'diag' })])
    expect(buildWarrantyRecord(j, undefined, catalog, '2026-12-04T00:00:00.000Z')).toBeUndefined()
    expect(ensureWarrantyRecord([], j, undefined, catalog, '2026-12-04T00:00:00.000Z').created).toBe(false)
  })

  it('generation is idempotent, and a voided record blocks regeneration', () => {
    const opt = premium()
    const j = job(opt.items, { quoteId: 'q-1' })
    const first = ensureWarrantyRecord([], j, quoteFor(opt), catalog, '2026-12-04T17:00:00.000Z')
    expect(first.created).toBe(true)
    const second = ensureWarrantyRecord(first.records, j, quoteFor(opt), catalog, '2026-12-05T00:00:00.000Z')
    expect(second.created).toBe(false)
    expect(second.records).toBe(first.records)
    const voided = first.records.map((r) => ({ ...r, voidedAt: '2026-12-06T00:00:00.000Z', voidReason: 'Sale unwound' }))
    const third = ensureWarrantyRecord(voided, j, quoteFor(opt), catalog, '2026-12-07T00:00:00.000Z')
    expect(third.created).toBe(false)
    expect(third.records).toBe(voided)
  })

  it('a later springs job on the same door supersedes the older springs component only', () => {
    const opt = premium()
    const j1 = job(opt.items, { quoteId: 'q-1', equipmentId: 'eq-1' })
    const first = ensureWarrantyRecord([], j1, quoteFor(opt), catalog, '2026-12-04T17:00:00.000Z')
    const opt2 = option('Standard Spring Pair', [line('Standard Springs', { catalogId: 'spr-1', variantId: 'pair' })])
    const j2 = job(opt2.items, {
      id: 'job-2', quoteId: 'q-2', equipmentId: 'eq-1', completedAt: '2027-03-01T10:00:00.000Z',
    })
    const second = ensureWarrantyRecord(first.records, j2, { ...quoteFor(opt2), id: 'q-2' }, catalog, '2027-03-01T11:00:00.000Z')
    expect(second.created).toBe(true)
    const old = second.records.find((r) => r.id === 'w_job-1')!
    expect(old.components.find((c) => c.category === 'springs')).toMatchObject({ supersededAt: '2027-03-01', supersededByJobId: 'job-2' })
    expect(old.components.find((c) => c.category === 'cables')!.supersededAt).toBeUndefined()
    expect(componentStatus(old.components.find((c) => c.category === 'springs')!, '2027-03-02')).toBe('superseded')
    // A job on a DIFFERENT door supersedes nothing.
    const j3 = job(opt2.items, { id: 'job-3', quoteId: 'q-2', equipmentId: 'eq-2', completedAt: '2027-04-01T10:00:00.000Z' })
    const third = ensureWarrantyRecord(second.records, j3, { ...quoteFor(opt2), id: 'q-2' }, catalog, '2027-04-01T11:00:00.000Z')
    const newer = third.records.find((r) => r.id === 'w_job-2')!
    expect(newer.components[0]!.supersededAt).toBeUndefined()
  })

  it('record status rolls up, and search finds by phone digits and address', () => {
    const opt = premium()
    const j = job(opt.items, { quoteId: 'q-1' })
    const rec = buildWarrantyRecord(j, quoteFor(opt), catalog, '2026-12-04T17:00:00.000Z')!
    expect(recordStatus(rec, '2027-01-01')).toBe('covered')
    expect(recordStatus({ ...rec, voidedAt: '2027-01-02T00:00:00.000Z' }, '2027-01-03')).toBe('voided')
    expect(searchWarranties([rec], '5550100')).toHaveLength(1)
    expect(searchWarranties([rec], 'main st')).toHaveLength(1)
    expect(searchWarranties([rec], 'nobody')).toHaveLength(0)
  })
})
