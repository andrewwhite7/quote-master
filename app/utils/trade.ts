// Company trade. Garage-door shops keep the spring calculator, garage starter
// book, and garage wording. Other trades get a generic service book and none
// of that UI. Missing or unknown values stay garage_doors so existing shops,
// including True Safe, do not change.

import { rollerHardware } from './rollerHardware'
import { seedCatalog, seedTemplates } from './seed'
import { otherStarterCatalog, otherStarterTemplates, starterCatalog, starterTemplates } from './starter'
import type { CatalogItem, Template } from './types'

export const TRADES = ['garage_doors', 'other'] as const
export type Trade = (typeof TRADES)[number]
export const DEFAULT_TRADE: Trade = 'garage_doors'

export const TRADE_OPTIONS: { value: Trade, label: string, hint: string }[] = [
  { value: 'garage_doors', label: 'Garage doors', hint: 'Springs, templates, and pricebook' },
  { value: 'other', label: 'Other (home services)', hint: 'Service call, diagnostic, labor, parts, and trip charge' },
]

const HINT_KEY = 'qm.signupTradeHint'

export function isTrade(value: unknown): value is Trade {
  return value === 'garage_doors' || value === 'other'
}

export function normalizeTrade(value: unknown): Trade {
  return value === 'other' ? 'other' : DEFAULT_TRADE
}

export function isGarageTrade(value: unknown): boolean {
  return normalizeTrade(value) === 'garage_doors'
}

const garageCatalogIds = (): Set<string> => {
  const ids = new Set<string>()
  for (const item of starterCatalog()) ids.add(item.id)
  for (const item of rollerHardware(false)) ids.add(item.id)
  for (const item of seedCatalog()) ids.add(item.id)
  return ids
}

const garageTemplateIds = (): Set<string> => {
  const ids = new Set<string>(['st-tpl-springs', 'st-tpl-opener', 'tpl-springs', 'tpl-openers', 'tpl-doors'])
  for (const t of starterTemplates()) ids.add(t.id)
  for (const t of seedTemplates(seedCatalog())) ids.add(t.id)
  return ids
}

let catalogIds: Set<string> | null = null
let templateIds: Set<string> | null = null

export function isGarageCatalogItem(item: Pick<CatalogItem, 'id'>): boolean {
  catalogIds ??= garageCatalogIds()
  return catalogIds.has(item.id)
}

export function isGarageTemplate(template: Pick<Template, 'id'>): boolean {
  templateIds ??= garageTemplateIds()
  return templateIds.has(template.id)
}

export function visibleCatalog<T extends Pick<CatalogItem, 'id'>>(catalog: T[], trade: unknown): T[] {
  if (isGarageTrade(trade)) return catalog
  return catalog.filter((item) => !isGarageCatalogItem(item))
}

export function visibleTemplates<T extends Pick<Template, 'id'>>(templates: T[], trade: unknown): T[] {
  if (isGarageTrade(trade)) return templates
  return templates.filter((template) => !isGarageTemplate(template))
}

export function missingGarageCatalog(catalog: Pick<CatalogItem, 'id'>[]): CatalogItem[] {
  const have = new Set(catalog.map((c) => c.id))
  return starterCatalog().filter((item) => !have.has(item.id))
}

export function missingGarageTemplates(templates: Pick<Template, 'id'>[], catalog: CatalogItem[]): Template[] {
  const have = new Set(templates.map((t) => t.id))
  return starterTemplates(catalog).filter((template) => !have.has(template.id))
}

export function missingOtherCatalog(catalog: Pick<CatalogItem, 'id'>[]): CatalogItem[] {
  const have = new Set(catalog.map((c) => c.id))
  return otherStarterCatalog().filter((item) => !have.has(item.id))
}

export function missingOtherTemplates(templates: Pick<Template, 'id'>[], catalog: CatalogItem[]): Template[] {
  const have = new Set(templates.map((t) => t.id))
  return otherStarterTemplates(catalog).filter((template) => !have.has(template.id))
}

export interface TradeCopy {
  visitList: string
  visitListHint: string
  visitDue: (n: number) => string
  visitEmpty: string
  visitOff: string
  visitReminder: string
  visitEmailTitle: string
  visitSettings: string
  quoteTitle: string
  starterCheckbox: string
  starterBlurb: (catalogCount: number, templateCount: number) => string
  visitLoadError: string
  visitEmailed: (email: string) => string
  jobDescriptionPlaceholder: string
  customerNotesPlaceholder: string
  templateCategoryPlaceholder: string
  itemNamePlaceholder: string
  warrantyPlaceholder: string
  equipmentNotesPlaceholder: string
  claimPlaceholder: string
}

export function tradeCopy(trade: unknown): TradeCopy {
  if (isGarageTrade(trade)) {
    return {
      visitList: 'Due for a tune-up',
      visitListHint: 'Past customers due for a visit',
      visitDue: (n) => n === 1 ? '1 customer due for a tune-up' : `${n} customers due for a tune-up`,
      visitEmpty: 'No customers are due for a tune-up.',
      visitOff: 'The tune-up list is turned off.',
      visitReminder: 'Send tune-up reminder',
      visitEmailTitle: 'Send a tune-up reminder?',
      visitSettings: 'Due for a tune-up',
      quoteTitle: 'Garage Door Service',
      starterCheckbox: 'Start with the garage-door starter pricebook',
      starterBlurb: (catalogCount, templateCount) =>
        `${catalogCount} starter items and ${templateCount === 2 ? 'two' : templateCount} Good / Better / Best templates. Every price is blank so nothing is made up. Set your main prices now, or later.`,
      visitLoadError: 'Could not load the tune-up list',
      visitEmailed: (email) => `Tune-up reminder emailed to ${email}`,
      jobDescriptionPlaceholder: 'Broken spring, door won’t open. Diagnose and repair.',
      customerNotesPlaceholder: 'Gate code, dog in the yard, door size, springs installed…',
      templateCategoryPlaceholder: 'Springs, Openers, Doors…',
      itemNamePlaceholder: 'e.g. Torsion Spring',
      warrantyPlaceholder: 'e.g. 5-year spring warranty, 1-year labor',
      equipmentNotesPlaceholder: 'Gate code, door condition, spring history, customer preferences…',
      claimPlaceholder: "e.g. Spring snapped, door won't open",
    }
  }
  return {
    visitList: 'Due for a visit',
    visitListHint: 'Past customers due for a visit',
    visitDue: (n) => n === 1 ? '1 customer due for a visit' : `${n} customers due for a visit`,
    visitEmpty: 'No customers are due for a visit.',
    visitOff: 'The visit list is turned off.',
    visitReminder: 'Send visit reminder',
    visitEmailTitle: 'Send a visit reminder?',
    visitSettings: 'Due for a visit',
    quoteTitle: 'Service',
    starterCheckbox: 'Start with the starter pricebook',
    starterBlurb: (catalogCount, templateCount) =>
      `${catalogCount} starter items and ${templateCount} service templates. Every price is blank so nothing is made up. Set your main prices now, or later.`,
    visitLoadError: 'Could not load the visit list',
    visitEmailed: (email) => `Visit reminder emailed to ${email}`,
    jobDescriptionPlaceholder: 'What needs doing. Diagnose and repair.',
    customerNotesPlaceholder: 'Gate code, dog in the yard, access notes…',
    templateCategoryPlaceholder: 'Service, Labor, Parts…',
    itemNamePlaceholder: 'e.g. Service Call',
    warrantyPlaceholder: 'e.g. 1-year labor warranty',
    equipmentNotesPlaceholder: 'Gate code, equipment condition, customer preferences…',
    claimPlaceholder: 'e.g. What the customer reported',
  }
}

export function springCalculatorRedirect(path: string, trade: unknown): '/' | null {
  if (isGarageTrade(trade)) return null
  const pathOnly = path.split('?')[0] ?? path
  if (pathOnly === '/spring-calculator' || pathOnly.startsWith('/spring-calculator/')) return '/'
  return null
}

/** True when signup came from the garage-door marketing page. */
export function cameFromGarageDoors(input: {
  referrer?: string | null
  search?: string | null
  utmSource?: string | null
  utmMedium?: string | null
  utmCampaign?: string | null
  utmContent?: string | null
  from?: string | null
}): boolean {
  const hay = [
    input.referrer,
    input.search,
    input.utmSource,
    input.utmMedium,
    input.utmCampaign,
    input.utmContent,
    input.from,
  ].map((v) => String(v ?? '').toLowerCase()).join(' ')
  if (!hay.trim()) return false
  if (hay.includes('squatchflow.com/garage-doors') || hay.includes('/garage-doors')) return true
  if (/\bgarage[-_ ]?doors?\b/.test(hay) && (hay.includes('utm_') || hay.includes('garage'))) return true
  return false
}

export function rememberSignupTradeHint(fromGarageDoors: boolean) {
  try {
    if (fromGarageDoors) sessionStorage.setItem(HINT_KEY, 'garage_doors')
  } catch { /* private mode */ }
}

export function readSignupTradeHint(): Trade | null {
  try {
    const v = sessionStorage.getItem(HINT_KEY)
    return isTrade(v) ? v : null
  } catch {
    return null
  }
}

/** Preselect Garage doors only when signup came from the garage-doors page. */
export function defaultSignupTrade(hint: Trade | null = readSignupTradeHint()): Trade | null {
  return hint === 'garage_doors' ? 'garage_doors' : null
}

export function canEditCompanyTrade(role: unknown): boolean {
  return role === 'owner'
}

export function tradeOption(trade: unknown): { value: Trade, label: string, hint: string } {
  const value = normalizeTrade(trade)
  return TRADE_OPTIONS.find((opt) => opt.value === value) ?? TRADE_OPTIONS[0]!
}

export function tradeSaveFailed(result: { error?: unknown, rows?: unknown[] | null }): boolean {
  if (result.error) return true
  return !Array.isArray(result.rows) || result.rows.length === 0
}

export function tradeErrorMessage(online: boolean, serverMessage?: string | null): string {
  if (!online) return "You're offline. Try again with signal."
  const text = String(serverMessage ?? '').trim()
  return text || 'Could not save the trade. Try again.'
}

/** After a failed save, the control must show the trade that is still stored. */
export function tradeAfterFailedSave(saved: Trade): Trade {
  return normalizeTrade(saved)
}

export function dictationPrompt(trade: unknown): string {
  if (isGarageTrade(trade)) {
    return 'Garage door service notes. Terms: torsion spring, extension spring, opener, LiftMaster, Chamberlain, Genie, '
      + '16x7, 9x7, 16x8, 8x7, R-value, insulated, weather seal, cable drum, bottom bracket, track, rollers, hinges, panel, safety sensors, '
      + 'photo eyes, trolley, header, jamb, struts, Wayne Dalton, Clopay, Amarr.'
  }
  return 'Home service notes. Terms: service call, diagnostic, labor hour, parts, trip charge, estimate, repair, maintenance.'
}
