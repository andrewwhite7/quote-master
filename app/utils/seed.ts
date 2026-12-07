// Starting data, taken from pricebook/ESTIMATE-TEMPLATES-BUILD-SHEET.md and
// pricebook/hcp-services-import.csv. It is only loaded on first launch (or from
// Settings > Reset to defaults). After that, edit everything inside the app.
//
// Costs: the build sheet gives a total cost per job. Opener labour cost (68) and
// spring package costs come from the build sheet; the door install line carries
// the whole 270 of labour + haul-away cost, so each door option's total cost
// matches the build sheet's margin table.

import type { CatalogItem, Settings, Template } from './types'
import { uid, lineFromCatalog } from './helpers'

export const seedSettings = (): Settings => ({
  businessName: 'TrueSafe Garage Door Repair',
  phone: '469-238-1831',
  email: 'office@example.com',
  website: 'truesafegaragedoors.com',
  license: '',
  preparedBy: 'Andrew White',
  // From truesafe-garage-doors/config/business.ts. Keep in sync with Google.
  rating: '5.0',
  reviewCount: '87',
  validDays: 30,
  presentOrder: 'high-low',
  terms: 'Prices include parts, labor and cleanup. Payment is due when the work is complete. Warranty terms are as listed for each option.',
  nextNumber: 1001,
  nextInvoiceNumber: 1001,
  showMargins: true,
  closedDays: [0],
})

export const seedCatalog = (): CatalogItem[] => [
  // Doors
  {
    id: 'door-16x7', category: 'Doors', name: 'Garage Door 16x7', price: 2110, cost: 703.62,
    variants: [
      { id: 'ni', name: 'Non-Insulated Steel', price: 2110, cost: 703.62 },
      { id: 'vb', name: 'Vinyl-Back Insulated', price: 2975, cost: 1353.12 },
      { id: 'sb', name: 'Steel-Back Insulated', price: 3185, cost: 1515.5 },
    ],
  },
  { id: 'door-lab', category: 'Doors', name: 'Door Install Labor - 16x7 Double', price: 700, cost: 270 },
  { id: 'door-haul', category: 'Doors', name: 'Haul Away - Double Door', price: 300, cost: 0 },
  { id: 'door-8x7', category: 'Doors', name: 'Door Install 8x7', price: 660, cost: 180 },
  { id: 'door-haul-1', category: 'Doors', name: 'Haul Away 8x7', price: 175, cost: 45 },
  { id: 'rollers', category: 'Doors', name: 'Roller Set Installed', description: 'Full set of quiet nylon rollers installed.', price: 149 },

  // Openers
  // Opener prices are the Housecall Pro installed price minus $250 install labor.
  { id: 'opn-b2310', category: 'Openers', name: 'Opener - Chamberlain B2310', price: 1000 },
  { id: 'opn-2420l', category: 'Openers', name: 'Opener - LiftMaster 2420L', price: 999 },
  { id: 'opn-6580l', category: 'Openers', name: 'Opener - LiftMaster 6580L', price: 1449 },
  { id: 'opn-6690l', category: 'Openers', name: 'Opener - LiftMaster 6690L', price: 1749 },
  { id: 'opn-98022', category: 'Openers', name: 'Opener - LiftMaster 98022 Wall Mount', price: 1949 },
  { id: 'opn-lab', category: 'Openers', name: 'Opener Install Labor', description: 'Mounting, rail, header bracket, sensors, force and limit calibration, programming and haul-away of the old unit.', price: 250, cost: 68 },
  { id: 'opn-minor', category: 'Openers', name: 'Opener Repair - Minor', description: 'Safety sensor, wall console, remote or keypad service.', price: 85, cost: 18 },
  { id: 'opn-major', category: 'Openers', name: 'Opener Repair - Major', description: 'Logic board, gear, belt, chain, trolley or capacitor, with full recalibration.', price: 130, cost: 27 },
  { id: 'opn-prog', category: 'Openers', name: 'Remote / Keypad Programming', price: 65, cost: 13 },

  // Springs
  // Housecall Pro prices (Nov 30, 2026). Pair is the package; Single for one spring.
  // No costs: spring and new-opener costs are not confirmed yet. Enter them in Pricebook.
  { id: 'spr-1', category: 'Springs', name: 'Standard Springs', price: 799, warranty: '2-year parts & labor warranty', warrantyMonths: 24, variants: [{ id: 'pair', name: 'Pair', price: 799 }, { id: 'single', name: 'Single', price: 699 }] },
  { id: 'spr-2', category: 'Springs', name: 'High-Cycle Springs', price: 1149, warranty: '5-year spring warranty', warrantyMonths: 60, variants: [{ id: 'pair', name: 'Pair', price: 1149 }, { id: 'single', name: 'Single', price: 999 }] },
  { id: 'spr-3', category: 'Springs', name: 'Lifetime DuraMaster Springs', price: 1399, warranty: 'Lifetime spring warranty', warrantyMonths: null, variants: [{ id: 'pair', name: 'Pair', price: 1399 }, { id: 'single', name: 'Single', price: 1249 }] },
  {
    id: 'spr-heavy', category: 'Springs', name: 'Heavy Door Upcharge', price: 95, cost: 20,
    description: 'Heavier insulated, wood or oversize door that needs thicker wire springs.',
    variants: [
      { id: 't3', name: 'T3 (.234-.243)', price: 95, cost: 20 },
      { id: 't4', name: 'T4 (.250-.262)', price: 175, cost: 48 },
      { id: 't5', name: 'T5 (Oversize)', price: 265, cost: 114 },
    ],
  },

  // Repairs
  { id: 'ot-1', category: 'Repairs', name: 'Door Off Track - Level 1', price: 225, cost: 45 },
  { id: 'ot-2', category: 'Repairs', name: 'Door Off Track - Level 2', price: 345, cost: 72 },
  { id: 'ot-3', category: 'Repairs', name: 'Door Off Track - Level 3', price: 445, cost: 101 },
  { id: 'hw-cd', category: 'Repairs', name: 'Cable and Drum Labor', price: 130, cost: 27 },
  { id: 'hw-br', category: 'Repairs', name: 'Bearing Labor', price: 130, cost: 27 },
  { id: 'hw-bb', category: 'Repairs', name: 'Bottom Bracket Labor (Pair)', price: 110, cost: 22 },
  // Andrew's settled prices (Dec 7, issue #113). Names match the quick-add chips (quickAddons.ts).
  // Part costs are the midpoints/top of the ranges in the issue; the labor is the price.
  { id: 'hw-orb', category: 'Repairs', name: 'Opener Reinforcement Bracket (ORB) - Installed', price: 149, cost: 19 },
  { id: 'hw-bb-l', category: 'Repairs', name: 'Bottom Bracket Replacement - Single, Left', price: 149, cost: 15 },
  { id: 'hw-bb-r', category: 'Repairs', name: 'Bottom Bracket Replacement - Single, Right', price: 149, cost: 15 },
  { id: 'hw-tb', category: 'Repairs', name: 'Top Bracket Replacement - Single', price: 49, cost: 10 },
  // Cost not confirmed yet: enter it in Pricebook so margins show.
  { id: 'hw-roll-add', category: 'Repairs', name: 'Rollers - Add-On', description: 'Set of rollers replaced during this visit.', price: 299 },
  { id: 'hw-ta', category: 'Repairs', name: 'Track Adjustment / Realign', price: 145, cost: 31 },
  { id: 'hw-ws', category: 'Repairs', name: 'Weatherseal Labor', price: 85, cost: 18 },

  // Service
  { id: 'diag', category: 'Service', name: 'Service Call / Diagnostic', description: 'Waived with any completed repair.', price: 69, cost: 30 },
  { id: 'tune-add', category: 'Service', name: 'Garage Door Tune-Up (Add-On)', description: '21-point tune-up done during this visit: lubrication, hardware torqued, balance and safety test.', price: 79, cost: 17 },
  { id: 'tune-std', category: 'Service', name: 'Garage Door Tune-Up', price: 159, cost: 40 },
  { id: 'club-yr', category: 'Service', name: 'TrueSafe Safety Club - Annual', description: 'Annual tune-up, 10% off all repairs, no diagnostic fee and priority same-day scheduling.', price: 149, cost: 40 },
  { id: 'after-hours', category: 'Service', name: 'After-Hours Service', price: 125, cost: 0 },
]

const li = (catalog: CatalogItem[], id: string, variantId?: string) =>
  lineFromCatalog(catalog.find((x) => x.id === id)!, variantId)

const install = 'Professional install, programming and haul-away of your old opener'

export const seedTemplates = (catalog: CatalogItem[]): Template[] => [
  {
    id: 'tpl-springs',
    name: 'Spring Replacement',
    category: 'Springs',
    addOnIds: ['club-yr'],
    options: [
      {
        id: uid(), tier: 'Good', name: 'Standard', badge: '',
        tagline: 'Get the door working again. Expected life 5-7 years.',
        features: [
          'Matched pair of 10,000-cycle torsion springs',
          'Both springs replaced together',
          'Full lubrication and door balance',
          'Complete safety test',
        ],
        warranty: '2-year parts & labor warranty',
        warrantyTerms: { springs: 24 },
        items: [li(catalog, 'spr-1', 'pair')],
      },
      {
        id: uid(), tier: 'Better', name: 'High-Cycle', badge: 'Most popular',
        tagline: 'Double the life of builder-grade springs: 12-16 years.',
        features: [
          'Matched pair of 25,000-cycle high-cycle springs',
          'New lift cables and cable drums',
          'New center bearing',
          'Full lubrication, balance and safety test',
          'Written safety report',
        ],
        warranty: '5-year spring warranty',
        warrantyTerms: { springs: 60 },
        items: [li(catalog, 'spr-2', 'pair')],
      },
      {
        id: uid(), tier: 'Best', name: 'Lifetime DuraMaster', badge: '',
        tagline: 'The last springs this door will need. 25+ year part.',
        features: [
          'Matched pair of 50,000-cycle springs',
          'New torsion tube and all three bearings',
          'New lift cables and cable drums',
          'Full set of 13-ball nylon rollers',
          '21-point tune-up, every hinge and bracket torqued',
          '2 free annual tune-ups + 1 year of the Safety Club',
        ],
        warranty: 'Lifetime spring warranty',
        warrantyTerms: { springs: null, parts: 0 },
        items: [li(catalog, 'spr-3', 'pair')],
      },
    ],
  },
  {
    id: 'tpl-openers',
    name: 'New Opener',
    category: 'Openers',
    addOnIds: ['tune-add'],
    options: [
      // Housecall Pro installed prices (opener + $250 install labor).
      ...([
        ['Good', 'LiftMaster 2420L', 'opn-2420l', 'LiftMaster 2420L opener'],
        ['Good', 'Chamberlain B2310', 'opn-b2310', 'Chamberlain B2310 opener'],
        ['Better', 'LiftMaster 6580L', 'opn-6580l', 'LiftMaster 6580L opener'],
        ['Premium', 'LiftMaster 6690L', 'opn-6690l', 'LiftMaster 6690L opener'],
        ['Best', 'LiftMaster 98022 Wall Mount', 'opn-98022', 'LiftMaster 98022 wall-mount opener'],
      ] as const).map(([tier, name, id, first]) => ({
        id: uid(), tier, name, badge: '', tagline: '', warranty: '',
        features: [first, ...(id === 'opn-98022' ? ['Mounts on the wall: no rail across your ceiling'] : []), 'Safety sensors installed and aligned', 'Force and limit calibration', install],
        items: [li(catalog, id), li(catalog, 'opn-lab')],
      })),
    ],
  },
  {
    id: 'tpl-doors',
    name: 'New Garage Door 16x7',
    category: 'Doors',
    addOnIds: ['rollers'],
    options: [
      {
        id: uid(), tier: 'Good', name: 'Non-Insulated Steel', badge: '',
        tagline: 'A clean new look at the best price.',
        features: ['New 16x7 non-insulated steel door', 'Professional installation', 'Old door removed and hauled away'],
        items: [li(catalog, 'door-16x7', 'ni'), li(catalog, 'door-lab'), li(catalog, 'door-haul')],
      },
      {
        id: uid(), tier: 'Better', name: 'Vinyl-Back Insulated', badge: 'Most popular',
        tagline: 'Quieter, stronger and keeps the garage cooler.',
        features: ['New 16x7 insulated door, vinyl back', 'Better temperature control and less noise', 'Professional installation', 'Old door removed and hauled away'],
        items: [li(catalog, 'door-16x7', 'vb'), li(catalog, 'door-lab'), li(catalog, 'door-haul')],
      },
      {
        id: uid(), tier: 'Best', name: 'Steel-Back Insulated', badge: '',
        tagline: 'Steel on both sides. The strongest, most dent-resistant door.',
        features: ['New 16x7 insulated door, steel back', 'Best temperature control and strength', 'Professional installation', 'Old door removed and hauled away'],
        items: [li(catalog, 'door-16x7', 'sb'), li(catalog, 'door-lab'), li(catalog, 'door-haul')],
      },
    ],
  },
]
