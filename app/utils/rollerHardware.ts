import type { CatalogItem } from './types'

/**
 * Rollers and Hardware defaults (#223). `priced` is true only for the built-in
 * legacy book, whose prices were settled for that company. Everything else
 * (the self-serve starter pricebook) gets the same structure with no prices,
 * flagged `starter` so the owner sets their own. Costs are never included.
 */
function roller(id: string, tier: string, customerName: string, description: string, price: number, priced: boolean): CatalogItem {
  const p = priced ? price : 0
  return {
    id, category: 'Rollers', name: `Rollers - ${tier}`, customerName, description, price: p,
    variants: [
      { id: 'add-on', name: 'Add-On', price: p },
      { id: 'standalone', name: 'Standalone', price: priced ? price + 100 : 0 },
    ],
    ...(tier === 'Good' ? {} : { warranty: 'Lifetime warranty on rollers', warrantyMonths: null }),
    ...(priced ? {} : { starter: true }),
  }
}

function hardware(id: string, name: string, description: string, price: number, priced: boolean): CatalogItem {
  return { id, category: 'Hardware', name, description, price: priced ? price : 0, ...(priced ? {} : { starter: true }) }
}

export const rollerHardware = (priced = true): CatalogItem[] => [
  roller('hw-roll-add', 'Good', 'Nylon rollers', 'Basic nylon rollers, 5-inch stem.', 299, priced),
  roller('hw-roll-better', 'Better', 'Upgraded capped nylon rollers', 'Capped nylon rollers, 7-inch stem, 20,000 cycles.', 399, priced),
  roller('hw-roll-best', 'Best', 'Precision-bearing rollers', 'Precision-bearing rollers, 7-inch stem, 100,000 cycles.', 499, priced),
  hardware('hw-hinge', 'Hinge Set Installed', 'Door hinges replaced and torqued.', 349, priced),
  hardware('hw-quiet', 'Quiet Hinge Kit Installed', 'Quiet hinge kit installed to reduce door noise.', 399, priced),
  hardware('hw-orb', 'Opener Reinforcement Bracket Installed', 'Bracket added to reinforce the top panel at the opener.', 149, priced),
  hardware('hw-bb-single', 'Bottom Bracket Replacement Single', 'One bottom bracket replaced.', 149, priced),
  hardware('hw-tb', 'Top Bracket Replacement Single', 'One top bracket replaced.', 49, priced),
  hardware('hw-end', 'HD Flanged End Bearing Plates', 'Heavy-duty end bearing plates installed.', 149, priced),
  hardware('hw-center', 'Sealed Center Bearing', 'Sealed center bearing installed.', 79, priced),
]
