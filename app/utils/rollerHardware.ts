import type { CatalogItem } from './types'

function roller(id: string, tier: string, description: string, price: number): CatalogItem {
  return {
    id, category: 'Rollers', name: `Rollers - ${tier}`, description, price,
    variants: [
      { id: 'add-on', name: 'Add-On', price },
      { id: 'standalone', name: 'Standalone', price: price + 100 },
    ],
    ...(tier === 'Good' ? {} : { warranty: 'Lifetime warranty on rollers', warrantyMonths: null }),
  }
}

// Service Spring #27CAP (Better) and #186471 (Best). Keep supplier references
// out of customer text. Costs belong to the individual company.
export const rollerHardware = (): CatalogItem[] => [
  roller('hw-roll-add', 'Good', 'Basic nylon rollers, 5-inch stem.', 299),
  roller('hw-roll-better', 'Better', 'Capped nylon rollers, 7-inch stem, 20,000 cycles.', 399),
  roller('hw-roll-best', 'Best', 'Precision-bearing rollers, 7-inch stem, 100,000 cycles.', 499),
  { id: 'hw-hinge', category: 'Hardware', name: 'Hinge Set Installed', price: 349 },
  { id: 'hw-quiet', category: 'Hardware', name: 'Quiet Hinge Kit Installed', price: 399 },
  { id: 'hw-orb', category: 'Hardware', name: 'Opener Reinforcement Bracket Installed', price: 149 },
  { id: 'hw-bb-single', category: 'Hardware', name: 'Bottom Bracket Replacement Single', price: 149 },
  { id: 'hw-tb', category: 'Hardware', name: 'Top Bracket Replacement Single', price: 49 },
  { id: 'hw-end', category: 'Hardware', name: 'HD Flanged End Bearing Plates', price: 149 },
  { id: 'hw-center', category: 'Hardware', name: 'Sealed Center Bearing', price: 79 },
]
