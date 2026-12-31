// Which built-in data a company may start from.
//
// The built-in seed (utils/seed.ts) is True Safe's own business name, phone,
// rating, supplier products and prices. The pricebook seed still loads for
// legacy companies (True Safe, QA Sandbox) on reset. Company identity from
// that seed is never a client default: the settings form starts blank and
// fills only from this company's saved record (#401). A company created by
// self-serve onboarding (settings.onboardedAt) never gets the pricebook seed
// either: it gets the generic starter data (utils/starter.ts) instead.

import type { CatalogItem, Settings, Template } from './types'
import { seedCatalog, seedSettings, seedTemplates } from './seed'
import { starterCatalog, starterPack, starterSettings, starterTemplates } from './starter'
import { normalizeTrade } from './trade'

/** Fields seed.ts fills with one real company's details. Not a form default. */
const SEEDED_IDENTITY = ['businessName', 'phone', 'email', 'website', 'preparedBy', 'rating', 'reviewCount'] as const

/** Defaults under whatever settings this device already has. Identity starts blank. */
export function baseSettings(onboarded: boolean, local?: Partial<Settings> | null): Settings {
  const base = onboarded ? starterSettings() : seedSettings()
  if (!onboarded) {
    for (const key of SEEDED_IDENTITY) base[key] = ''
  }
  return { ...base, ...(local ?? {}) }
}

/**
 * What the settings form may show before sync. A copy already on this device
 * wins, then the company record from the server. Neither falls back to seed
 * identity.
 */
export function initialCompanySettings(
  onboarded: boolean,
  local: Partial<Settings> | null,
  tenant?: Partial<Settings> | null,
): Settings {
  return baseSettings(onboarded, local ?? tenant ?? {})
}

/** True when the tenant record has not arrived and a sync is still in progress. */
export function companyDetailsLoading(ready: boolean, syncState: string): boolean {
  return !ready && (syncState === 'idle' || syncState === 'syncing')
}

/** The pricebook an empty company starts from (also "Reset to defaults"). */
export function defaultPricebook(onboarded: boolean, trade?: unknown): { catalog: CatalogItem[], templates: Template[] } {
  if (!onboarded) {
    const catalog = seedCatalog()
    return { catalog, templates: seedTemplates(catalog) }
  }
  if (normalizeTrade(trade) === 'other') {
    const pack = starterPack('other')
    return { catalog: pack.catalog, templates: pack.templates }
  }
  const catalog = starterCatalog()
  return { catalog, templates: starterTemplates(catalog) }
}
