import { describe, expect, it } from 'vitest'
import { navItems } from '../../app/utils/nav'
import { defaultPricebook } from '../../app/utils/seedGuard'
import { otherStarterCatalog, otherStarterTemplates, starterCatalog, starterPack, starterTemplates } from '../../app/utils/starter'
import { attentionCards } from '../../app/utils/todayHome'
import { tuneUpEmailDraft } from '../../app/utils/tuneUp'
import {
  cameFromGarageDoors,
  canEditCompanyTrade,
  defaultSignupTrade,
  isGarageCatalogItem,
  isGarageTemplate,
  missingGarageCatalog,
  missingGarageTemplates,
  missingOtherCatalog,
  missingOtherTemplates,
  normalizeTrade,
  springCalculatorRedirect,
  tradeAfterFailedSave,
  tradeCopy,
  tradeErrorMessage,
  tradeOption,
  tradeSaveFailed,
  visibleCatalog,
  visibleTemplates,
} from '../../app/utils/trade'
import { readFileSync } from 'node:fs'

describe('trade gating', () => {
  it('treats missing or unknown trade as garage doors', () => {
    expect(normalizeTrade(undefined)).toBe('garage_doors')
    expect(normalizeTrade('hvac')).toBe('garage_doors')
    expect(normalizeTrade('other')).toBe('other')
  })

  it('hides the spring calculator for other trades', () => {
    expect(navItems({ manage: true, revenue: true }, 'Today', 'garage_doors').some((i) => i.to === '/spring-calculator')).toBe(true)
    expect(navItems({ manage: true, revenue: true }, 'Today', 'other').some((i) => i.to === '/spring-calculator')).toBe(false)
    expect(springCalculatorRedirect('/spring-calculator', 'other')).toBe('/')
    expect(springCalculatorRedirect('/spring-calculator', 'garage_doors')).toBeNull()
  })

  it('uses visit wording instead of tune-up wording for other trades', () => {
    expect(navItems({ manage: true, revenue: true }, 'Today', 'other').find((i) => i.to === '/tune-up')?.label).toBe('Due for a visit')
    expect(tradeCopy('other').visitList).toBe('Due for a visit')
    expect(attentionCards({ office: true, unscheduled: 0, waiting: 0, tuneUps: 2, garage: false })[0]?.title).toBe('2 customers due for a visit')
    const draft = tuneUpEmailDraft({
      name: 'Pat Lee', workDone: 'Repair', lastJobDate: '2025-12-01', reasons: ['interval'], warrantyEndsOn: '',
    }, { business: 'Oak Home Co', phone: '469-555-0100', trade: 'other' })
    expect(draft.subject).toBe('Time for a visit from Oak Home Co')
    expect(draft.subject).not.toMatch(/garage/i)
    expect(draft.text).not.toMatch(/tune-up/)
  })

  it('hides garage starter templates and catalog items for other trades without dropping custom rows', () => {
    const catalog = [...starterCatalog(), { id: 'custom-1', category: 'Service', name: 'Custom', price: 0 }]
    const templates = [...starterTemplates(), { id: 'custom-tpl', name: 'Custom', category: 'Custom', options: [], addOnIds: [] }]
    expect(visibleCatalog(catalog, 'other').map((c) => c.id)).toEqual(['custom-1'])
    expect(visibleTemplates(templates, 'other').map((t) => t.id)).toEqual(['custom-tpl'])
    expect(visibleCatalog(catalog, 'garage_doors')).toHaveLength(catalog.length)
    expect(isGarageCatalogItem({ id: 'st-spring-pair' })).toBe(true)
    expect(isGarageTemplate({ id: 'st-tpl-springs' })).toBe(true)
  })
})

describe('trade seeding', () => {
  it('seeds garage starter data for garage doors and generic service data for other', () => {
    const garage = starterPack('garage_doors')
    expect(garage.templates.map((t) => t.name)).toEqual(['Spring Replacement', 'New Opener'])
    expect(garage.catalog.some((c) => /spring|opener|garage/i.test(c.name))).toBe(true)

    const other = starterPack('other')
    expect(other.catalog.map((c) => c.name)).toEqual(['Service Call', 'Diagnostic', 'Labor Hour', 'Parts', 'Trip Charge'])
    expect(other.templates.map((t) => t.name)).toEqual(['Service Call', 'Labor and Parts'])
    expect(JSON.stringify(other)).not.toMatch(/spring|garage|opener|torsion/i)
    expect(other.catalog.every((c) => c.price === 0 && c.starter)).toBe(true)
    expect(defaultPricebook(true, 'other').catalog).toEqual(otherStarterCatalog())
    expect(defaultPricebook(true, 'garage_doors').templates.map((t) => t.id)).toEqual(starterTemplates().map((t) => t.id))
    expect(otherStarterTemplates().every((t) => t.options.every((o) => o.items.every((l) => other.catalog.some((c) => c.id === l.catalogId))))).toBe(true)
  })

  it('adds missing garage starter rows without duplicating existing ids', () => {
    const existing = starterCatalog().slice(0, 2)
    const missing = missingGarageCatalog(existing)
    expect(missing.every((item) => !existing.some((c) => c.id === item.id))).toBe(true)
    expect(missingGarageCatalog(starterCatalog())).toEqual([])
    expect(missingGarageTemplates(starterTemplates(), starterCatalog())).toEqual([])
    expect(missingGarageTemplates([], starterCatalog()).map((t) => t.id)).toEqual(['st-tpl-springs', 'st-tpl-opener'])
  })

  it('adds missing generic starter rows without duplicating existing ids', () => {
    const existing = otherStarterCatalog().slice(0, 2)
    const missing = missingOtherCatalog(existing)
    expect(missing.every((item) => !existing.some((c) => c.id === item.id))).toBe(true)
    expect(missingOtherCatalog(otherStarterCatalog())).toEqual([])
    expect(missingOtherTemplates(otherStarterTemplates(), otherStarterCatalog())).toEqual([])
    expect(missingOtherTemplates([], otherStarterCatalog()).map((t) => t.id)).toEqual(['st-tpl-service-call', 'st-tpl-labor'])
  })

  it('gates leftover tune-up and spring wording when trade is other', () => {
    const other = tradeCopy('other')
    expect(other.visitLoadError).not.toMatch(/tune-up/i)
    expect(other.visitEmailed('pat@example.com')).not.toMatch(/tune-up/i)
    expect(other.jobDescriptionPlaceholder).not.toMatch(/spring/i)
    expect(other.customerNotesPlaceholder).not.toMatch(/spring/i)
    expect(other.claimPlaceholder).not.toMatch(/spring/i)
    expect(tradeCopy('garage_doors').jobDescriptionPlaceholder).toMatch(/spring/i)
    expect(tradeCopy('garage_doors').claimPlaceholder).toBe("e.g. Spring snapped, door won't open")
  })

  it('defaults signup to garage doors when the visit came from the garage-doors page', () => {
    expect(cameFromGarageDoors({ referrer: 'https://squatchflow.com/garage-doors' })).toBe(true)
    expect(cameFromGarageDoors({ utmCampaign: 'garage-doors' })).toBe(true)
    expect(cameFromGarageDoors({ search: '?utm_source=site&utm_campaign=garage_doors' })).toBe(true)
    expect(cameFromGarageDoors({ referrer: 'https://example.com/' })).toBe(false)
  })

  it('preselects Garage doors only for a garage-doors signup hint', () => {
    expect(defaultSignupTrade('garage_doors')).toBe('garage_doors')
    expect(defaultSignupTrade(null)).toBeNull()
    expect(defaultSignupTrade('other')).toBeNull()
  })
})

describe('settings trade save and read-only view', () => {
  it('reverts to the saved trade when the save fails, including offline and a zero-row update', () => {
    expect(tradeAfterFailedSave('garage_doors')).toBe('garage_doors')
    expect(tradeSaveFailed({ error: { message: 'nope' }, rows: [{ trade: 'other' }] })).toBe(true)
    expect(tradeSaveFailed({ error: null, rows: [] })).toBe(true)
    expect(tradeSaveFailed({ error: null, rows: [{ trade: 'other' }] })).toBe(false)
    expect(tradeErrorMessage(false)).toMatch(/offline/i)
    expect(tradeErrorMessage(true, '')).toBe('Could not save the trade. Try again.')
  })

  it('lets only the owner edit trade and shows the current trade as a read-only value', () => {
    expect(canEditCompanyTrade('owner')).toBe(true)
    expect(canEditCompanyTrade('admin')).toBe(false)
    expect(canEditCompanyTrade('tech')).toBe(false)
    expect(tradeOption('other')).toMatchObject({ value: 'other', label: 'Other (home services)' })
    const settings = readFileSync(new URL('../../app/pages/settings.vue', import.meta.url), 'utf8')
    expect(settings).toContain('settings-trade-readonly')
    expect(settings).toContain('Only the owner can change the company trade.')
    expect(settings).not.toContain("opacity-60")
    expect(settings).toContain('role="alert"')
    expect(settings).toContain('i-lucide-circle-alert')
    expect(settings).toContain('text-error')
    expect(settings).toContain('other-starter-offer')
  })
})
