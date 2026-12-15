// Tap, don't type: preset add-on chips for the quote builder, and the default
// option name generated from an option's line items.
//
// Chips only ever point at pricebook items the company already has. Nothing is
// added to the pricebook and no price is invented here: a preset whose item is
// not in the book simply produces no chip.
import type { CatalogItem, LineItem } from './types'

interface Preset {
  /** Short label used in generated option names, e.g. "ORB". */
  short: string
  /** Matches the pricebook item name. */
  match: RegExp
}

export const PRESETS: Preset[] = [
  { short: 'Left Bottom Bracket', match: /\bleft\b.*\bbottom\s+bracket|\bbottom\s+bracket\b.*\b(left|lh)\b/i },
  { short: 'Right Bottom Bracket', match: /\bright\b.*\bbottom\s+bracket|\bbottom\s+bracket\b.*\b(right|rh)\b/i },
  { short: 'Bottom Brackets', match: /\bbottom\s+bracket/i },
  { short: 'ORB', match: /\borb\b|operator\s+rail\s+bracket|opener\s+rail\s+bracket/i },
  { short: 'Rollers', match: /\broller/i },
  { short: 'Cables', match: /\bcable/i },
  { short: 'Drums', match: /\bdrum/i },
  { short: 'Bearings', match: /\bbearing/i },
]

const WARRANTY = /warrant/i
const ADD_ON = /add.?on/i

export interface AddonChip {
  key: string
  label: string
  item: CatalogItem
  variantId?: string
  warranty: boolean
}

function presetFor(name: string): Preset | undefined {
  // Specific presets (left/right) come before the generic bottom-bracket one.
  return PRESETS.find((p) => p.match.test(name))
}

/** The chips this company's pricebook can back, in preset order. */
export function addonChips(catalog: CatalogItem[]): AddonChip[] {
  const out: AddonChip[] = []
  for (const preset of PRESETS) {
    const items = catalog.filter((c) => presetFor(c.name) === preset)
    // Tiered items with an Add-On / Standalone choice (rollers) get one chip:
    // the first such item's Add-On. The rest stay a tap away in the picker.
    const tiered = (c: CatalogItem) => !!c.variants?.some((v) => ADD_ON.test(v.name))
    const firstTiered = items.find(tiered)
    for (const warranty of [false, true]) {
      for (const item of items.filter((c) => WARRANTY.test(c.name) === warranty)) {
        if (tiered(item) && item !== firstTiered) continue
        const variants = tiered(item)
          ? [item.variants!.find((v) => ADD_ON.test(v.name))]
          : item.variants?.length ? item.variants : [undefined]
        for (const v of variants) {
          out.push({
            key: `${item.id}:${v?.id ?? ''}`,
            label: v && !ADD_ON.test(v.name) ? `${item.name} - ${v.name}` : item.name,
            item,
            variantId: v?.id,
            warranty,
          })
        }
      }
    }
  }
  return out
}

/** Short, readable label for one line: "ORB", "Springs", "Cable and Drum". */
function shortLabel(li: LineItem, catalog: CatalogItem[]): string {
  const c = li.catalogId ? catalog.find((x) => x.id === li.catalogId) : undefined
  const base = (c?.name ?? li.name).trim()
  const preset = presetFor(base)
  if (preset) return preset.short
  return base
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\b(labor|install|installation|repair|with warranty|warranty)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "ORB + Rollers", "Springs + Cables". Empty when there is nothing to name. */
export function autoOptionName(items: LineItem[], catalog: CatalogItem[] = []): string {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const li of items) {
    if (!li.name.trim() && !li.catalogId) continue
    const s = shortLabel(li, catalog)
    const k = s.toLowerCase()
    if (!s || seen.has(k)) continue
    seen.add(k)
    parts.push(s)
  }
  if (parts.length <= 3) return parts.join(' + ')
  return `${parts.slice(0, 2).join(' + ')} + ${parts.length - 2} more`
}

/**
 * The name to use after the items changed. A generated name follows the items;
 * a name the user typed is never touched. "Generated" means blank, or equal to
 * what the items before the change would have produced.
 */
export function nextOptionName(
  current: string, before: LineItem[], after: LineItem[], catalog: CatalogItem[] = [],
): string {
  const cur = current.trim()
  if (cur && cur !== autoOptionName(before, catalog)) return current
  return autoOptionName(after, catalog)
}

/** A second tap on the same chip inside this window is a double tap, not a second line. */
export const CHIP_DEDUPE_MS = 1000

export interface LastChipAdd { key: string, at: number }

/** True when `key` (a chip's catalog item and variant) was added less than `windowMs` ago. */
export function isDuplicateChipTap(
  last: LastChipAdd | null | undefined, key: string, now: number, windowMs = CHIP_DEDUPE_MS,
): boolean {
  return !!last && last.key === key && now - last.at >= 0 && now - last.at < windowMs
}
