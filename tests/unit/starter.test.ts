import { describe, expect, it } from 'vitest'
import { HEADLINE_IDS, STARTER_CATEGORIES, starterCatalog, starterSettings, starterTemplates, unpricedStarterCount } from '../../app/utils/starter'
import { seedCatalog, seedSettings } from '../../app/utils/seed'
import { baseSettings, companyDetailsLoading, defaultPricebook, initialCompanySettings } from '../../app/utils/seedGuard'
import { deriveChecklist } from '../../app/utils/gettingStarted'

const BANNED = /true\s*safe|truesafe|duramaster|liftmaster|chamberlain|genie|housecall|safety club|469-238|truesafegaragedoors/i

describe('starter data', () => {
  const catalog = starterCatalog()
  const templates = starterTemplates(catalog)
  it('has no True Safe, supplier or brand strings anywhere', () => {
    expect(JSON.stringify({ catalog, templates, settings: starterSettings() })).not.toMatch(BANNED)
  })
  it('never invents a price', () => {
    expect(catalog.every((c) => c.price === 0 && c.starter === true && (c.variants ?? []).every((v) => v.price === 0) && c.cost === undefined)).toBe(true)
    expect(unpricedStarterCount(catalog)).toBe(catalog.length)
  })
  it('has valid shapes, unique ids and the required categories', () => {
    expect(new Set(catalog.map((c) => c.id)).size).toBe(catalog.length)
    expect(new Set(catalog.map((c) => c.category))).toEqual(new Set(STARTER_CATEGORIES))
    for (const c of catalog) expect(c.name.length).toBeGreaterThan(0)
    expect(templates.map((t) => t.name)).toEqual(['Spring Replacement', 'New Opener'])
    for (const t of templates) {
      expect(t.options.map((o) => o.tier)).toEqual(['Good', 'Better', 'Best'])
      for (const id of t.addOnIds) expect(catalog.some((c) => c.id === id)).toBe(true)
    }
  })
  it('every template line resolves to a catalog item', () => {
    for (const t of templates) for (const o of t.options) for (const l of o.items) {
      expect(catalog.some((c) => c.id === l.catalogId)).toBe(true)
    }
  })
  it('has the headline items', () => {
    for (const id of HEADLINE_IDS) expect(catalog.some((c) => c.id === id)).toBe(true)
  })
  it('settings are blank of any company identity', () => {
    const s = starterSettings()
    expect([s.businessName, s.phone, s.website, s.rating, s.reviewCount, s.preparedBy]).toEqual(['', '', '', '', '', ''])
  })
})

describe('seed leak guard', () => {
  it('an onboarded org never gets the True Safe seed', () => {
    expect(JSON.stringify(baseSettings(true))).not.toMatch(BANNED)
    expect(baseSettings(true).businessName).toBe('')
    const d = defaultPricebook(true)
    expect(JSON.stringify(d)).not.toMatch(BANNED)
    expect(d.catalog.every((c) => c.starter)).toBe(true)
  })
  it('a new company pricebook has no TrueSafe or True Safe strings', () => {
    // /true\s*safe/ matches "TrueSafe" and "True Safe". Both seeds a new
    // company can receive: the generic starter, and the built-in book an
    // empty company gets on first sign-in.
    const branded = /true\s*safe/i
    expect(JSON.stringify(defaultPricebook(true))).not.toMatch(branded)
    expect(JSON.stringify(defaultPricebook(false))).not.toMatch(branded)
    expect(seedCatalog().find((c) => c.id === 'club-yr')?.name).toBe('Safety Club - Annual')
  })
  it('a legacy org keeps the pricebook seed and none of another company’s identity', () => {
    const s = baseSettings(false)
    expect([s.businessName, s.phone, s.email, s.website, s.preparedBy, s.rating, s.reviewCount]).toEqual(['', '', '', '', '', '', ''])
    expect(JSON.stringify(s)).not.toMatch(BANNED)
    expect(s.validDays).toBe(seedSettings().validDays)
    expect(s.closedDays).toEqual(seedSettings().closedDays)
    expect(s.nextNumber).toBe(seedSettings().nextNumber)
    expect(seedSettings().website).toMatch(/truesafe/i)
    expect(defaultPricebook(false).catalog).toEqual(seedCatalog())
  })
  it('a saved company record fills the blanks', () => {
    expect(baseSettings(false, { phone: '1' }).phone).toBe('1')
    expect(baseSettings(false, { phone: '1' }).businessName).toBe('')
    expect(baseSettings(false, { businessName: 'Acme Doors', website: 'acme.example' })).toMatchObject({
      businessName: 'Acme Doors', website: 'acme.example', phone: '',
    })
  })
  it('local settings win over defaults', () => {
    expect(baseSettings(true, { businessName: 'Acme Doors' }).businessName).toBe('Acme Doors')
  })
  it('starts from this company’s record, never the seed, and skeletons until that record arrives', () => {
    const tenant = { businessName: 'Northwind Doors', phone: '469-555-0100', website: 'https://northwind.test' }
    expect(initialCompanySettings(false, null, tenant)).toMatchObject(tenant)
    expect(initialCompanySettings(false, { businessName: 'On this device' }, tenant).businessName).toBe('On this device')
    expect(initialCompanySettings(false, null, null).businessName).toBe('')
    expect(JSON.stringify(initialCompanySettings(false, null, null))).not.toMatch(BANNED)
    expect(companyDetailsLoading(false, 'idle')).toBe(true)
    expect(companyDetailsLoading(false, 'syncing')).toBe(true)
    expect(companyDetailsLoading(true, 'syncing')).toBe(false)
    expect(companyDetailsLoading(false, 'offline')).toBe(false)
    expect(companyDetailsLoading(false, 'error')).toBe(false)
  })
})

describe('getting started checklist', () => {
  const base = { settings: { onboardedAt: '2026-12-12T00:00:00Z', businessName: '', phone: '' }, catalog: starterCatalog(), quotes: [], manage: true, stripeConnect: false }
  it('starts at 0 of 3 with Stripe hidden', () => {
    const c = deriveChecklist(base)
    expect(c.visible).toBe(true)
    expect([c.done, c.total]).toEqual([0, 3])
    expect(c.items.some((i) => i.key === 'stripe')).toBe(false)
  })
  it('shows Stripe when the flag is on', () => {
    expect(deriveChecklist({ ...base, stripeConnect: true }).total).toBe(4)
  })
  it('completes from real data', () => {
    const catalog = starterCatalog().map((c, i) => i === 0 ? { ...c, price: 250 } : c)
    const c = deriveChecklist({ ...base, settings: { ...base.settings, businessName: 'Acme', phone: '555' }, catalog, quotes: [{ status: 'sent' }] })
    expect(c.complete).toBe(true)
    expect(c.visible).toBe(false)
  })
  it('completes when an owner prices a starter item or variant from the pricebook', () => {
    const settings = { ...base.settings, businessName: 'Acme', phone: '555' }
    const quotes = [{ status: 'sent' as const }]
    // Starter flag still set, as in a freshly priced row.
    const spring = starterCatalog().map((c) => c.id === 'st-spring-pair' ? { ...c, price: 250 } : c)
    expect(deriveChecklist({ ...base, settings, catalog: spring, quotes }).complete).toBe(true)
    const roller = starterCatalog().map((c) => c.id === 'hw-roll-add' ? { ...c, variants: c.variants!.map((v) => ({ ...v, price: 299 })) } : c)
    expect(deriveChecklist({ ...base, settings, catalog: roller, quotes }).complete).toBe(true)
    expect(deriveChecklist({ ...base, settings, catalog: starterCatalog(), quotes }).complete).toBe(false)
  })
  it('a draft is not a sent quote', () => {
    expect(deriveChecklist({ ...base, quotes: [{ status: 'draft' }] }).items.find((i) => i.key === 'quote')!.done).toBe(false)
  })
  it('hidden for techs, legacy orgs and after dismissal', () => {
    expect(deriveChecklist({ ...base, manage: false }).visible).toBe(false)
    expect(deriveChecklist({ ...base, settings: { ...base.settings, onboardedAt: undefined } }).visible).toBe(false)
    expect(deriveChecklist({ ...base, settings: { ...base.settings, checklistDismissed: true } }).visible).toBe(false)
  })
})

import { composeTerms, unpricedLinesOnQuote } from '../../app/utils/starter'
describe('wizard helpers', () => {
  it('composes terms', () => {
    expect(composeTerms({ payment: 'Payment is due on completion', warranty: '1-year labor warranty', taxPercent: 8.25 }))
      .toBe('Payment is due on completion. Sales tax of 8.25% is added to the total. 1-year labor warranty.')
    expect(composeTerms({ payment: '', warranty: '', taxPercent: null })).toBe('')
  })
  it('counts distinct unpriced starter items on a quote', () => {
    const cat = starterCatalog()
    const opt = { items: [{ catalogId: 'st-spring-pair', price: 0 }, { catalogId: 'st-spring-pair', price: 0 }, { catalogId: 'st-tune-up', price: 0 }, { catalogId: 'x', price: 0 }] }
    expect(unpricedLinesOnQuote([opt], cat)).toBe(2)
    expect(unpricedLinesOnQuote([{ items: [{ catalogId: 'st-spring-pair', price: 100 }] }], cat)).toBe(0)
  })
})
