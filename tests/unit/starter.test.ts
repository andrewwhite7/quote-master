import { describe, expect, it } from 'vitest'
import { HEADLINE_IDS, STARTER_CATEGORIES, starterCatalog, starterSettings, starterTemplates, unpricedStarterCount } from '../../app/utils/starter'
import { seedCatalog, seedSettings } from '../../app/utils/seed'
import { baseSettings, defaultPricebook } from '../../app/utils/seedGuard'
import { deriveChecklist } from '../../app/utils/gettingStarted'

const BANNED = /true\s*safe|truesafe|duramaster|liftmaster|chamberlain|genie|housecall|safety club|469-238|truesafegaragedoors/i

describe('starter data', () => {
  const catalog = starterCatalog()
  const templates = starterTemplates(catalog)
  it('has no True Safe, supplier or brand strings anywhere', () => {
    expect(JSON.stringify({ catalog, templates, settings: starterSettings() })).not.toMatch(BANNED)
  })
  it('never invents a price', () => {
    expect(catalog.filter(c => !['Hardware', 'Rollers'].includes(c.category)).every((c) => c.price === 0 && c.starter === true && !c.variants && c.cost === undefined)).toBe(true)
    expect(unpricedStarterCount(catalog)).toBe(catalog.length - 10)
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
  it('a legacy org is unchanged', () => {
    expect(baseSettings(false)).toEqual(seedSettings())
    expect(baseSettings(false, { phone: '1' })).toEqual({ ...seedSettings(), phone: '1' })
    expect(defaultPricebook(false).catalog).toEqual(seedCatalog())
  })
  it('local settings win over defaults', () => {
    expect(baseSettings(true, { businessName: 'Acme Doors' }).businessName).toBe('Acme Doors')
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
    const catalog = starterCatalog().map((c, i) => i === 0 ? { ...c, starter: undefined, price: 250 } : c)
    const c = deriveChecklist({ ...base, settings: { ...base.settings, businessName: 'Acme', phone: '555' }, catalog, quotes: [{ status: 'sent' }] })
    expect(c.complete).toBe(true)
    expect(c.visible).toBe(false)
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
