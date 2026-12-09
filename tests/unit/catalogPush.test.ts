import { describe, expect, it } from 'vitest'
import { applyCatalogPush, findHandSetLines } from '../../app/utils/catalogPush'
import { catalogLinePrice } from '../../app/utils/helpers'
import type { CatalogItem, LineItem, Quote, QuoteOption, Template } from '../../app/utils/types'

const PAIR = 'Standard Springs - Pair'
const SINGLE = 'Standard Springs - Single'

function springs(pair = 799, single = 699, extra: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id: 'spr-1', category: 'Springs', name: 'Standard Springs', price: Math.min(pair, single),
    description: 'Torsion springs', warranty: '2-year parts & labor warranty', warrantyMonths: 24,
    variants: [
      { id: 'pair', name: 'Pair', price: pair, cost: 11 },
      { id: 'single', name: 'Single', price: single, cost: 8 },
    ],
    ...extra,
  }
}

function line(partial: Partial<LineItem> & Pick<LineItem, 'id' | 'name' | 'price'>): LineItem {
  return { qty: 1, ...partial }
}

function option(partial: Partial<QuoteOption> & Pick<QuoteOption, 'id' | 'items'>): QuoteOption {
  return { tier: 'Good', name: 'Standard', features: [], warranty: 'old warranty', ...partial }
}

function quote(partial: Partial<Quote> & Pick<Quote, 'id' | 'status' | 'options'>): Quote {
  return {
    number: 1004, createdAt: '', updatedAt: '',
    customer: { name: 'Jane Smith', phone: '', email: '', address: '' },
    title: '', note: '', addOns: [], showItems: false,
    ...partial,
  }
}

function template(options: QuoteOption[], name = 'Spring Replacement'): Template {
  return { id: 'tpl-springs', name, category: 'Springs', options, addOnIds: [] }
}

describe('hand-set lines', () => {
  const previous = springs(799, 699)
  const next = springs(801, 710)

  it('lists a line whose price differs from the old catalog price, and not one still on it', () => {
    const custom = line({ id: 'custom', name: PAIR, price: 750, catalogId: 'spr-1', variantId: 'pair', qty: 2, cost: 4 })
    const catalog = line({ id: 'catalog', name: PAIR, price: 799, catalogId: 'spr-1', variantId: 'pair' })
    const singleCustom = line({ id: 'single-custom', name: SINGLE, price: 650, catalogId: 'spr-1', variantId: 'single' })
    const singleCatalog = line({ id: 'single-catalog', name: SINGLE, price: 699, catalogId: 'spr-1', variantId: 'single' })
    const quotes = [quote({
      id: 'q1', status: 'draft', number: 9088, customer: { name: 'Pat Jones', phone: '', email: '', address: '' },
      options: [option({ id: 'o1', tier: 'Good', name: 'Standard', items: [custom, catalog, singleCustom, singleCatalog] })],
    })]
    const found = findHandSetLines({ next, previous, quotes, templates: [] })
    expect(found.map((row) => row.lineName)).toEqual([PAIR, SINGLE])
    const pairRow = found[0]!
    expect(pairRow.place).toBe('Quote #9088 · Pat Jones')
    expect(pairRow.optionLabel).toBe('Good · Standard')
    expect(pairRow.currentPrice).toBe(750)
    expect(pairRow.nextPrice).toBe(next.variants![0]!.price)
    expect(pairRow.nextPrice).toBe(catalogLinePrice(custom, next))
    const singleRow = found[1]!
    expect(singleRow.currentPrice).toBe(650)
    expect(singleRow.nextPrice).toBe(710)
    expect(singleRow.nextPrice).not.toBe(801)
  })

  it('treats a price that matches the old catalog price to the cent as not hand-set', () => {
    const sameCent = line({ id: 'cents', name: PAIR, price: 799.004, catalogId: 'spr-1', variantId: 'pair' })
    const off = line({ id: 'off', name: PAIR, price: 750.1, catalogId: 'spr-1', variantId: 'pair' })
    const quotes = [quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [sameCent, off] })] })]
    const found = findHandSetLines({ next, previous, quotes, templates: [] })
    expect(found.map((row) => row.key.endsWith(':off'))).toEqual([true])
    expect(found[0]!.currentPrice).toBe(750.1)
  })

  it('still lists a typed price that already equals the new catalog price', () => {
    const already = line({ id: 'already', name: PAIR, price: 801, catalogId: 'spr-1', variantId: 'pair' })
    const quotes = [quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [already] })] })]
    const found = findHandSetLines({ next, previous, quotes, templates: [] })
    expect(found).toHaveLength(1)
    expect(found[0]!.currentPrice).toBe(801)
    expect(found[0]!.nextPrice).toBe(801)
  })

  it('lists a template line the same way, with the template name', () => {
    const typed = line({ id: 'tline', name: PAIR, price: 700, catalogId: 'spr-1', variantId: 'pair' })
    const found = findHandSetLines({
      next, previous, quotes: [],
      templates: [template([option({ id: 'to', items: [typed] })])],
    })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'template', place: 'Template · Spring Replacement', currentPrice: 700, nextPrice: 801 })
  })

  it('skips sent, approved, declined, and signed quotes', () => {
    const typed = (id: string) => line({ id, name: PAIR, price: 750, catalogId: 'spr-1', variantId: 'pair' })
    const approval = { optionId: 'o', addOnIds: [], total: 1, signedName: 'Pat', at: '2026-01-01T00:00:00.000Z' }
    const quotes = [
      quote({ id: 'sent', status: 'sent', options: [option({ id: 'o', items: [typed('a')] })] }),
      quote({ id: 'approved', status: 'approved', options: [option({ id: 'o', items: [typed('b')] })] }),
      quote({ id: 'declined', status: 'declined', options: [option({ id: 'o', items: [typed('c')] })] }),
      quote({ id: 'signed', status: 'draft', approval, options: [option({ id: 'o', items: [typed('d')] })] }),
    ]
    expect(findHandSetLines({ next, previous, quotes, templates: [] })).toEqual([])
  })

  it('does not list a line whose variant was removed, because there is no catalog price to copy', () => {
    const orphan = line({ id: 'gone', name: 'Standard Springs - Triple', price: 500, catalogId: 'spr-1', variantId: 'triple' })
    const quotes = [quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [orphan] })] })]
    expect(findHandSetLines({ next, previous, quotes, templates: [] })).toEqual([])
  })

  it('does not list anything when the old catalog price is unknown', () => {
    const typed = line({ id: 'custom', name: PAIR, price: 750, catalogId: 'spr-1', variantId: 'pair' })
    const quotes = [quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [typed] })] })]
    expect(findHandSetLines({ next, quotes, templates: [] })).toEqual([])
  })

  it('ignores a broken options list', () => {
    const quotes = [quote({ id: 'q', status: 'draft', options: [null, { id: 'bare', tier: '', name: '', features: [] }] as unknown as QuoteOption[] })]
    expect(() => findHandSetLines({ next, previous, quotes, templates: [] })).not.toThrow()
    expect(findHandSetLines({ next, previous, quotes, templates: [] })).toEqual([])
  })
})

describe('selective apply', () => {
  const previous = springs(799, 699)
  const next = springs(801, 710, { name: 'Standard Springs', description: 'Updated description', warranty: '3-year parts warranty', warrantyMonths: 36 })

  function world() {
    const custom = line({ id: 'custom', name: 'Deal pair', price: 750, catalogId: 'spr-1', variantId: 'pair', qty: 3, cost: 4, description: 'typed', warrantyMonths: 12 })
    const catalog = line({ id: 'catalog', name: PAIR, price: 799, catalogId: 'spr-1', variantId: 'pair', qty: 2, cost: 1, description: 'old' })
    const other = line({ id: 'other', name: 'Haul Away', price: 300, catalogId: 'door-haul', qty: 1 })
    const addon = { id: 'addon', name: 'Standard Springs', price: 640, catalogId: 'spr-1', selected: true }
    const draft = quote({
      id: 'q-draft', status: 'draft', number: 9088,
      customer: { name: 'Pat Jones', phone: '', email: '', address: '' },
      options: [option({ id: 'o1', items: [custom, catalog, other] })],
      addOns: [addon],
    })
    const sent = quote({
      id: 'q-sent', status: 'sent', number: 9080,
      options: [option({ id: 'os', items: [line({ id: 'sent-line', name: PAIR, price: 700, catalogId: 'spr-1', variantId: 'pair' })] })],
    })
    const signed = quote({
      id: 'q-signed', status: 'draft', number: 9081,
      approval: { optionId: 'o', addOnIds: [], total: 1, signedName: 'Pat', at: '2026-01-01T00:00:00.000Z' },
      options: [option({ id: 'og', items: [line({ id: 'signed-line', name: PAIR, price: 700, catalogId: 'spr-1', variantId: 'pair' })] })],
    })
    const tplLine = line({ id: 'tline', name: PAIR, price: 700, catalogId: 'spr-1', variantId: 'pair', cost: 3, description: 'template' })
    const tpl = template([option({ id: 'to', items: [tplLine], warranty: 'template warranty' })])
    return { draft, sent, signed, tpl, custom, catalog, other, addon, tplLine }
  }

  it('updates lines still at the old price and leaves unchecked hand-set prices untouched', () => {
    const { draft, sent, signed, tpl, other, addon } = world()
    const beforeSent = structuredClone(sent)
    const beforeSigned = structuredClone(signed)
    const result = applyCatalogPush({
      next, previous, quotes: [draft, sent, signed], templates: [tpl], overwrite: new Set(),
    })
    expect(result.handSet.map((row) => row.currentPrice).sort()).toEqual([700, 750])
    const custom = draft.options[0]!.items[0]!
    const catalog = draft.options[0]!.items[1]!
    expect(custom.price).toBe(750)
    expect(custom.cost).toBe(11)
    expect(custom.name).toBe(PAIR)
    expect(custom.description).toBe('Updated description')
    expect(custom.warrantyMonths).toBe(36)
    expect(custom.qty).toBe(3)
    expect(catalog.price).toBe(next.variants![0]!.price)
    expect(catalog.price).toBe(801)
    expect(catalog.cost).toBe(11)
    expect(catalog.name).toBe(PAIR)
    expect(catalog.description).toBe('Updated description')
    expect(catalog.warrantyMonths).toBe(36)
    expect(catalog.qty).toBe(2)
    expect(other.price).toBe(300)
    expect(other.name).toBe('Haul Away')
    expect(addon.price).toBe(640)
    expect(draft.options[0]!.warranty).toBe('3-year parts warranty')
    expect(tpl.options[0]!.items[0]!.price).toBe(700)
    expect(tpl.options[0]!.items[0]!.cost).toBe(11)
    expect(tpl.options[0]!.items[0]!.description).toBe('Updated description')
    expect(tpl.options[0]!.items[0]!.warrantyMonths).toBe(36)
    expect(tpl.options[0]!.warranty).toBe('3-year parts warranty')
    expect(sent).toEqual(beforeSent)
    expect(signed).toEqual(beforeSigned)
    expect(result.changed).toBe(2)
    expect(result.lines).toBe(3)
  })

  it('copies the catalog price onto only the hand-set lines the owner checked', () => {
    const { draft, tpl } = world()
    const found = findHandSetLines({ next, previous, quotes: [draft], templates: [tpl] })
    const draftKey = found.find((row) => row.kind === 'draft')!.key
    applyCatalogPush({
      next, previous, quotes: [draft], templates: [tpl], overwrite: new Set([draftKey]),
    })
    expect(draft.options[0]!.items[0]!.price).toBe(801)
    expect(draft.options[0]!.items[0]!.cost).toBe(11)
    expect(draft.options[0]!.items[0]!.name).toBe(PAIR)
    expect(draft.options[0]!.items[0]!.description).toBe('Updated description')
    expect(draft.options[0]!.items[0]!.warrantyMonths).toBe(36)
    expect(tpl.options[0]!.items[0]!.price).toBe(700)
    expect(tpl.options[0]!.items[0]!.cost).toBe(11)
    expect(tpl.options[0]!.items[0]!.description).toBe('Updated description')
    expect(tpl.options[0]!.items[0]!.warrantyMonths).toBe(36)
    expect(tpl.options[0]!.warranty).toBe('3-year parts warranty')
  })

  it('does not write during a dry run', () => {
    const { draft, tpl } = world()
    const before = JSON.stringify({ draft, tpl })
    const result = applyCatalogPush({ next, previous, quotes: [draft], templates: [tpl], dryRun: true })
    expect(JSON.stringify({ draft, tpl })).toBe(before)
    expect(result.handSet).toHaveLength(2)
    expect(result.changed).toBe(2)
    expect(result.lines).toBe(3)
  })

  it('with no old catalog price, copies the catalog price onto every linked draft and template line', () => {
    const { draft, sent } = world()
    const beforeSent = sent.options[0]!.items[0]!.price
    applyCatalogPush({ next, quotes: [draft, sent], templates: [] })
    expect(draft.options[0]!.items[0]!.price).toBe(801)
    expect(draft.options[0]!.items[1]!.price).toBe(801)
    expect(sent.options[0]!.items[0]!.price).toBe(beforeSent)
  })

  it('copies a non-variant price exactly, including cents, and leaves the typed price when unchecked', () => {
    const previousItem: CatalogItem = { id: 'tune', category: 'Service', name: 'Tune-Up', price: 159, cost: 40, description: 'old', warrantyMonths: 12 }
    const nextItem: CatalogItem = { id: 'tune', category: 'Service', name: 'Tune-Up', price: 10.25, cost: 3.5, description: 'new', warrantyMonths: 0 }
    const typed = line({ id: 'typed', name: 'Tune-Up', price: 90, catalogId: 'tune', cost: 1, description: 'keep' })
    const plain = line({ id: 'plain', name: 'Tune-Up', price: 159, catalogId: 'tune' })
    const byName = line({ id: 'by-name', name: 'Tune-Up', price: 159 })
    const draft = quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [typed, plain, byName] })] })
    const found = findHandSetLines({ next: nextItem, previous: previousItem, quotes: [draft], templates: [] })
    expect(found.map((row) => row.currentPrice)).toEqual([90])
    expect(found[0]!.nextPrice).toBe(10.25)
    applyCatalogPush({ next: nextItem, previous: previousItem, quotes: [draft], templates: [], overwrite: new Set() })
    expect(typed.price).toBe(90)
    expect(typed.cost).toBe(3.5)
    expect(typed.description).toBe('new')
    expect(typed.warrantyMonths).toBe(0)
    expect(plain.price).toBe(10.25)
    expect(plain.cost).toBe(3.5)
    expect(plain.description).toBe('new')
    expect(plain.warrantyMonths).toBe(0)
    expect(byName.price).toBe(10.25)
    expect(byName.catalogId).toBe('tune')
  })

  it('leaves a removed variant alone and does not invent a price for it', () => {
    const orphan = line({ id: 'gone', name: 'Standard Springs - Triple', price: 500, catalogId: 'spr-1', variantId: 'triple', cost: 9 })
    const draft = quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [orphan], warranty: 'stay' })] })
    applyCatalogPush({ next, previous, quotes: [draft], templates: [], overwrite: new Set(['q:o:gone']) })
    expect(orphan.price).toBe(500)
    expect(orphan.cost).toBe(9)
    expect(draft.options[0]!.warranty).toBe(next.warranty)
  })

  it('with nothing checked, only lines still at the old catalog price change price', () => {
    const quiet = springs(801, 710)
    const custom = line({ id: 'custom', name: PAIR, price: 750, catalogId: 'spr-1', variantId: 'pair', cost: 11, description: quiet.description, warrantyMonths: 24 })
    const catalog = line({ id: 'catalog', name: PAIR, price: 799, catalogId: 'spr-1', variantId: 'pair', cost: 11, description: quiet.description, warrantyMonths: 24 })
    const second = line({ id: 'other-opt', name: PAIR, price: 799, catalogId: 'spr-1', variantId: 'pair', cost: 11, description: quiet.description, warrantyMonths: 24 })
    const draft = quote({
      id: 'q', status: 'draft',
      options: [
        option({ id: 'o1', items: [custom] }),
        option({ id: 'o2', tier: 'Better', name: 'Plus', items: [second, catalog] }),
      ],
    })
    const result = applyCatalogPush({ next: quiet, previous, quotes: [draft], templates: [], overwrite: new Set() })
    expect(result.handSet.map((row) => row.key)).toEqual(['q:o1:custom'])
    expect(draft.options[0]!.items[0]!.price).toBe(750)
    expect(draft.options[1]!.items[0]!.price).toBe(801)
    expect(draft.options[1]!.items[1]!.price).toBe(801)
    expect(result.lines).toBe(2)
  })

  it('counts no line changes when nothing is checked and every linked line is hand-set', () => {
    const nextItem = springs(801, 710)
    const custom = line({
      id: 'custom', name: PAIR, price: 750, catalogId: 'spr-1', variantId: 'pair',
      cost: 11, description: nextItem.description, warrantyMonths: 24,
    })
    const draft = quote({
      id: 'q', status: 'draft',
      options: [option({ id: 'o', warranty: nextItem.warranty, items: [custom] })],
    })
    const result = applyCatalogPush({ next: nextItem, previous, quotes: [draft], templates: [], overwrite: new Set() })
    expect(result.handSet).toHaveLength(1)
    expect(result.lines).toBe(0)
    expect(custom.price).toBe(750)
    expect(custom.description).toBe(nextItem.description)
  })

  it('keeps a typed price when only non-price catalog fields changed', () => {
    const samePrice = springs(799, 699, { description: 'Notes only' })
    const custom = line({ id: 'custom', name: PAIR, price: 750, catalogId: 'spr-1', variantId: 'pair', description: 'typed' })
    const catalog = line({ id: 'catalog', name: PAIR, price: 799, catalogId: 'spr-1', variantId: 'pair', description: 'old' })
    const draft = quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [custom, catalog] })] })
    expect(findHandSetLines({ next: samePrice, previous, quotes: [draft], templates: [] })).toEqual([])
    const before = JSON.stringify(draft)
    const dry = applyCatalogPush({ next: samePrice, previous, quotes: [draft], templates: [], dryRun: true })
    expect(JSON.stringify(draft)).toBe(before)
    expect(dry.changed).toBeGreaterThan(0)
    applyCatalogPush({ next: samePrice, previous, quotes: [draft], templates: [] })
    expect(custom.price).toBe(750)
    expect(custom.description).toBe('Notes only')
    expect(catalog.price).toBe(799)
    expect(catalog.description).toBe('Notes only')
  })

  it('keeps a typed price on another variant when only one variant price changes', () => {
    const nextPair = springs(801, 699, { description: 'Updated description' })
    const typedSingle = line({ id: 'single', name: SINGLE, price: 650, catalogId: 'spr-1', variantId: 'single', description: 'typed', cost: 8, warrantyMonths: 24 })
    const pairAtOld = line({ id: 'pair', name: PAIR, price: 799, catalogId: 'spr-1', variantId: 'pair', description: 'old' })
    const draft = quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [typedSingle, pairAtOld] })] })
    expect(findHandSetLines({ next: nextPair, previous, quotes: [draft], templates: [] })).toEqual([])
    applyCatalogPush({ next: nextPair, previous, quotes: [draft], templates: [] })
    expect(typedSingle.price).toBe(650)
    expect(typedSingle.description).toBe('Updated description')
    expect(typedSingle.cost).toBe(8)
    expect(pairAtOld.price).toBe(801)
    expect(pairAtOld.description).toBe('Updated description')
  })

  it('leaves a null or missing price alone, and does not treat it as 0', () => {
    const zeroCatalog = springs(0, 699)
    const nextZero = springs(50, 699)
    const missing = line({ id: 'missing', name: PAIR, price: undefined as unknown as number, catalogId: 'spr-1', variantId: 'pair', description: 'keep' })
    const empty = line({ id: 'empty', name: PAIR, price: null as unknown as number, catalogId: 'spr-1', variantId: 'pair', description: 'keep' })
    const zero = line({ id: 'zero', name: PAIR, price: 0, catalogId: 'spr-1', variantId: 'pair' })
    const draft = quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [missing, empty, zero] })] })
    const found = findHandSetLines({ next: nextZero, previous: zeroCatalog, quotes: [draft], templates: [] })
    expect(found.map((row) => row.key)).toEqual([])
    applyCatalogPush({ next: nextZero, previous: zeroCatalog, quotes: [draft], templates: [], overwrite: new Set() })
    expect(missing.price).toBeUndefined()
    expect(missing.description).toBe('keep')
    expect(empty.price).toBeNull()
    expect(empty.description).toBe('keep')
    expect(zero.price).toBe(50)
    const checked = line({ id: 'checked', name: PAIR, price: undefined as unknown as number, catalogId: 'spr-1', variantId: 'pair' })
    const again = quote({ id: 'q2', status: 'draft', options: [option({ id: 'o2', items: [checked] })] })
    applyCatalogPush({
      next, previous, quotes: [again], templates: [], overwrite: new Set(['q2:o2:checked']),
    })
    expect(checked.price).toBe(801)
  })

  it('matches a legacy line by name when it has no catalog id', () => {
    const legacy = line({ id: 'legacy', name: PAIR, price: 750 })
    const draft = quote({ id: 'q', status: 'draft', options: [option({ id: 'o', items: [legacy] })] })
    const found = findHandSetLines({ next, previous, quotes: [draft], templates: [] })
    expect(found).toHaveLength(1)
    expect(found[0]!.currentPrice).toBe(750)
    expect(found[0]!.nextPrice).toBe(801)
    applyCatalogPush({ next, previous, quotes: [draft], templates: [], overwrite: new Set([found[0]!.key]) })
    expect(legacy.price).toBe(801)
    expect(legacy.catalogId).toBe('spr-1')
    expect(legacy.variantId).toBe('pair')
  })
})
