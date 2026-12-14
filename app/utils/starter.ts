// Generic garage-door starter data for companies created through self-serve
// onboarding. Single source of truth: the server route passes this JSON to the
// bootstrap_org SQL function, so nothing is duplicated in SQL.
//
// Rules (tests/unit/starter.test.ts enforces them):
// - No True Safe branding, no supplier or product-brand names.
// - No invented prices: every item is price 0 and `starter: true` until the
//   owner sets a price.

import type { CatalogItem, Settings, Template } from './types'
import { SQUATCHFLOW_BRAND } from './brand'
import { lineFromCatalog, uid } from './helpers'

const item = (id: string, category: string, name: string, description?: string): CatalogItem => ({
  id, category, name, price: 0, starter: true, ...(description ? { description } : {}),
})

/** The ~6 items the wizard's quick-price table asks about. */
export const HEADLINE_IDS = ['st-spring-pair', 'st-spring-single', 'st-opener-belt', 'st-service-call', 'st-tune-up', 'st-rollers'] as const

export const starterCatalog = (): CatalogItem[] => [
  // Springs
  item('st-spring-pair', 'Springs', 'Torsion Spring Replacement - Pair', 'Matched pair of torsion springs installed, door balanced and safety tested.'),
  item('st-spring-single', 'Springs', 'Torsion Spring Replacement - Single', 'One torsion spring replaced, door balanced and safety tested.'),
  item('st-spring-hc-pair', 'Springs', 'High-Cycle Torsion Spring - Pair', 'Longer-life matched pair of torsion springs installed, door balanced and safety tested.'),
  item('st-spring-hc-bundle', 'Springs', 'Lifetime Torsion Spring Package - Pair', 'Longest-life matched pair with new bearings, cables and a full tune-up.'),
  // Rollers & Hardware
  item('st-rollers', 'Rollers & Hardware', 'Roller Set Replacement', 'Full set of quiet nylon rollers installed.'),
  item('st-hinges', 'Rollers & Hardware', 'Hinge Replacement', 'Worn or cracked hinges replaced and torqued.'),
  item('st-bearings', 'Rollers & Hardware', 'Center Bearing Replacement'),
  item('st-bracket', 'Rollers & Hardware', 'Bottom Bracket Replacement - Pair'),
  item('st-weatherseal', 'Rollers & Hardware', 'Bottom Weatherseal Replacement'),
  // Cables
  item('st-cable-pair', 'Cables', 'Lift Cable Replacement - Pair', 'Both lift cables replaced, door balanced and tested.'),
  item('st-cable-single', 'Cables', 'Lift Cable Replacement - Single'),
  item('st-drums', 'Cables', 'Cable Drum Replacement - Pair'),
  // Openers
  item('st-opener-belt', 'Openers', 'Belt Drive Opener Install', 'Quiet belt drive opener installed with safety sensors, force and limit calibration, and programming.'),
  item('st-opener-chain', 'Openers', 'Chain Drive Opener Install', 'Chain drive opener installed with safety sensors, force and limit calibration, and programming.'),
  item('st-opener-wall', 'Openers', 'Wall-Mount Opener Install', 'Wall-mount opener installed; no rail across the ceiling.'),
  item('st-opener-repair', 'Openers', 'Opener Repair'),
  item('st-opener-remote', 'Openers', 'Remote / Keypad Programming'),
  // Repairs
  item('st-off-track', 'Repairs', 'Door Off Track Repair', 'Door reset on its track, rollers and track checked.'),
  item('st-track-align', 'Repairs', 'Track Adjustment / Realignment'),
  item('st-panel', 'Repairs', 'Door Panel Replacement'),
  item('st-sensor', 'Repairs', 'Safety Sensor Replacement - Pair'),
  // Service
  item('st-service-call', 'Service', 'Service Call / Diagnostic', 'Inspection and diagnosis of the problem.'),
  item('st-tune-up', 'Service', 'Garage Door Tune-Up', 'Lubrication, hardware torqued, balance and safety test.'),
  item('st-after-hours', 'Service', 'After-Hours Service'),
]

export const STARTER_CATEGORIES = ['Springs', 'Rollers & Hardware', 'Cables', 'Openers', 'Repairs', 'Service']

const li = (catalog: CatalogItem[], id: string) => lineFromCatalog(catalog.find((x) => x.id === id)!)

export const starterTemplates = (catalog: CatalogItem[] = starterCatalog()): Template[] => [
  {
    id: 'st-tpl-springs',
    name: 'Spring Replacement',
    category: 'Springs',
    addOnIds: ['st-tune-up'],
    options: [
      {
        id: uid(), tier: 'Good', name: 'Standard', badge: '',
        tagline: 'Get the door working again.',
        features: ['Matched pair of torsion springs', 'Both springs replaced together', 'Full lubrication and door balance', 'Complete safety test'],
        items: [li(catalog, 'st-spring-pair')],
      },
      {
        id: uid(), tier: 'Better', name: 'High-Cycle', badge: 'Most popular',
        tagline: 'Springs built to last much longer.',
        features: ['Matched pair of high-cycle torsion springs', 'New lift cables', 'Full lubrication, balance and safety test'],
        items: [li(catalog, 'st-spring-hc-pair'), li(catalog, 'st-cable-pair')],
      },
      {
        id: uid(), tier: 'Best', name: 'Lifetime Package', badge: '',
        tagline: 'The last springs this door will need.',
        features: ['Longest-life matched pair of springs', 'New bearings and lift cables', 'Full roller set', 'Tune-up and safety test'],
        items: [li(catalog, 'st-spring-hc-bundle'), li(catalog, 'st-rollers'), li(catalog, 'st-tune-up')],
      },
    ],
  },
  {
    id: 'st-tpl-opener',
    name: 'New Opener',
    category: 'Openers',
    addOnIds: ['st-tune-up'],
    options: [
      {
        id: uid(), tier: 'Good', name: 'Chain Drive', badge: '',
        tagline: 'Dependable and budget friendly.',
        features: ['Chain drive opener installed', 'Safety sensors installed and aligned', 'Force and limit calibration', 'Remotes programmed'],
        items: [li(catalog, 'st-opener-chain')],
      },
      {
        id: uid(), tier: 'Better', name: 'Belt Drive', badge: 'Most popular',
        tagline: 'Quiet, smooth operation.',
        features: ['Belt drive opener installed', 'Safety sensors installed and aligned', 'Force and limit calibration', 'Remotes programmed'],
        items: [li(catalog, 'st-opener-belt')],
      },
      {
        id: uid(), tier: 'Best', name: 'Wall Mount', badge: '',
        tagline: 'Quietest, and frees up the ceiling.',
        features: ['Wall-mount opener installed', 'No rail across your ceiling', 'Safety sensors installed and aligned', 'Remotes programmed'],
        items: [li(catalog, 'st-opener-wall')],
      },
    ],
  },
]

/** Blank, brand-free company settings. Nothing here belongs to any real company. */
export const starterSettings = (): Settings => ({
  // New companies start Evergreen (SquatchFlow's color), never True Safe's navy.
  // DEFAULT_BRAND stays navy for existing companies that never picked one.
  brand: SQUATCHFLOW_BRAND,
  businessName: '',
  phone: '',
  email: '',
  website: '',
  license: '',
  preparedBy: '',
  rating: '',
  reviewCount: '',
  validDays: 30,
  showFinancing: false,
  financingTerm: 36,
  presentOrder: 'high-low',
  terms: 'Payment is due when the work is complete.',
  nextNumber: 1001,
  nextInvoiceNumber: 1001,
  showMargins: false,
  closedDays: [0],
})

/** Price-less starter items still in the pricebook (the "2 items still need a price" warning). */
export function unpricedStarterCount(catalog: CatalogItem[]): number {
  return catalog.filter((c) => c.starter && !(c.price > 0)).length
}

/** Distinct starter items on a quote that still have no price ("2 items still need a price"). Never blocks sending. */
export function unpricedLinesOnQuote(options: { items: { catalogId?: string, price: number }[] }[], catalog: CatalogItem[]): number {
  const starters = new Set(catalog.filter((c) => c.starter && !(c.price > 0)).map((c) => c.id))
  const ids = new Set<string>()
  for (const o of options) for (const l of o.items) if (l.catalogId && starters.has(l.catalogId) && !(l.price > 0)) ids.add(l.catalogId)
  return ids.size
}

export interface TermsInput { payment: string, warranty: string, taxPercent?: number | null }

/** The quote terms text the wizard's step 2 builds (and previews). */
export function composeTerms(i: TermsInput): string {
  const parts: string[] = []
  const pay = i.payment.trim()
  if (pay) parts.push(pay.replace(/\.?$/, '.'))
  if (i.taxPercent && i.taxPercent > 0) parts.push(`Sales tax of ${+i.taxPercent.toFixed(3)}% is added to the total.`)
  const w = i.warranty.trim()
  if (w) parts.push(w.replace(/\.?$/, '.'))
  return parts.join(' ')
}
