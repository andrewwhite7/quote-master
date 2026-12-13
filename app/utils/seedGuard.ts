// Which built-in data a company may start from.
//
// The built-in seed (utils/seed.ts) is True Safe's own business name, phone,
// rating, supplier products and prices. It exists for legacy companies (True
// Safe, QA Sandbox) and must behave exactly as before. A company created by
// self-serve onboarding (settings.onboardedAt) never gets any of it: it gets
// the generic starter data (utils/starter.ts) instead.

import type { CatalogItem, Settings, Template } from './types'
import { seedCatalog, seedSettings, seedTemplates } from './seed'
import { starterCatalog, starterSettings, starterTemplates } from './starter'

/** Defaults under whatever settings this device already has. */
export function baseSettings(onboarded: boolean, local?: Partial<Settings>): Settings {
  return { ...(onboarded ? starterSettings() : seedSettings()), ...(local ?? {}) }
}

/** The pricebook an empty company starts from (also "Reset to defaults"). */
export function defaultPricebook(onboarded: boolean): { catalog: CatalogItem[], templates: Template[] } {
  const catalog = onboarded ? starterCatalog() : seedCatalog()
  return { catalog, templates: onboarded ? starterTemplates(catalog) : seedTemplates(catalog) }
}
