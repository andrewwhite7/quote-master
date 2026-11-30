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
  email: 'andrewjwhitework@gmail.com',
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
  showMargins: true,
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
  { id: 'opn-cham', category: 'Openers', name: 'Opener - Chamberlain', price: 750, cost: 216.5 },
  { id: 'opn-belt', category: 'Openers', name: 'Opener - LiftMaster Belt Drive', price: 1000, cost: 340.99 },
  { id: 'opn-hd', category: 'Openers', name: 'Opener - LiftMaster Heavy Duty (Battery + WiFi)', price: 1599, cost: 575.89 },
  { id: 'opn-wall', category: 'Openers', name: 'Opener - Wall Mount Jackshaft (Battery + WiFi)', price: 2045, cost: 743.79 },
  { id: 'opn-lab', category: 'Openers', name: 'Opener Install Labor', description: 'Mounting, rail, header bracket, sensors, force and limit calibration, programming and haul-away of the old unit.', price: 250, cost: 68 },
  { id: 'opn-minor', category: 'Openers', name: 'Opener Repair - Minor', description: 'Safety sensor, wall console, remote or keypad service.', price: 85, cost: 18 },
  { id: 'opn-major', category: 'Openers', name: 'Opener Repair - Major', description: 'Logic board, gear, belt, chain, trolley or capacitor, with full recalibration.', price: 130, cost: 27 },
  { id: 'opn-prog', category: 'Openers', name: 'Remote / Keypad Programming', price: 65, cost: 13 },

  // Springs
  { id: 'spr-1', category: 'Springs', name: 'Package 1 - Repair', price: 650, cost: 99, warranty: '1-year parts & labor warranty' },
  { id: 'spr-2', category: 'Springs', name: 'Package 2 - Protect', price: 895, cost: 191, warranty: '5-year spring warranty' },
  { id: 'spr-3', category: 'Springs', name: 'Package 3 - TrueSafe Lifetime', price: 1395, cost: 301, warranty: 'Lifetime spring warranty' },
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
        id: uid(), tier: 'Good', name: 'Repair', badge: '',
        tagline: 'Get the door working again. Expected life 5-7 years.',
        features: [
          'Matched pair of 10,000-cycle torsion springs',
          'Both springs replaced together',
          'Full lubrication and door balance',
          'Complete safety test',
        ],
        warranty: '1-year parts & labor warranty',
        items: [li(catalog, 'spr-1')],
      },
      {
        id: uid(), tier: 'Better', name: 'Protect', badge: 'Most popular',
        tagline: 'Double the life of builder-grade springs: 12-16 years.',
        features: [
          'Matched pair of 25,000-cycle high-cycle springs',
          'New lift cables and cable drums',
          'New center bearing',
          'Full lubrication, balance and safety test',
          'Written safety report',
        ],
        warranty: '5-year spring warranty',
        items: [li(catalog, 'spr-2')],
      },
      {
        id: uid(), tier: 'Best', name: 'TrueSafe Lifetime', badge: '',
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
        items: [li(catalog, 'spr-3')],
      },
    ],
  },
  {
    id: 'tpl-openers',
    name: 'New Opener',
    category: 'Openers',
    addOnIds: ['tune-add'],
    options: [
      {
        id: uid(), tier: 'Good', name: 'Chamberlain', badge: '',
        tagline: 'Reliable, everyday opener.',
        features: ['Chamberlain opener', 'Safety sensors installed and aligned', 'Force and limit calibration', install],
        items: [li(catalog, 'opn-cham'), li(catalog, 'opn-lab')],
      },
      {
        id: uid(), tier: 'Better', name: 'LiftMaster Belt Drive', badge: 'Most popular',
        tagline: 'Ultra-quiet. Right choice with living space above the garage.',
        features: ['LiftMaster belt-drive opener', 'Ultra-quiet belt drive', 'Safety sensors installed and aligned', install],
        items: [li(catalog, 'opn-belt'), li(catalog, 'opn-lab')],
      },
      {
        id: uid(), tier: 'Premium', name: 'LiftMaster Heavy Duty', badge: '',
        tagline: 'Opens in a power outage and from your phone.',
        features: ['LiftMaster heavy-duty opener', 'Battery backup: your car is never trapped', 'WiFi: open, close and monitor from your phone', install],
        items: [li(catalog, 'opn-hd'), li(catalog, 'opn-lab')],
      },
      {
        id: uid(), tier: 'Best', name: 'Wall Mount Jackshaft', badge: '',
        tagline: 'No rail across your ceiling. The quietest opener made.',
        features: ['Wall-mount jackshaft opener', 'Frees up all your overhead storage', 'Battery backup and WiFi', install],
        items: [li(catalog, 'opn-wall'), li(catalog, 'opn-lab')],
      },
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
