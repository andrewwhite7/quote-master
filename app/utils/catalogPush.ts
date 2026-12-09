// Pushing a pricebook item into drafts and templates.
// A line is hand-set when its price differs from the old catalog price.
// The chooser lists a hand-set line only when the catalog price for that
// line actually changed. An unchecked line keeps its price and still takes
// the other catalog fields. overwriteAll copies every field, including price,
// which is the push the old confirm does when no price changed.
// Sent, approved, and signed quotes are never in this list.
import { toRaw } from 'vue'
import type { CatalogItem, LineItem, Quote, QuoteOption, Template } from './types'
import { catalogLinePrice, linksTo, listedOptions, refreshLine } from './helpers'

export interface HandSetChoice {
  /** Stable id for the checkbox. Not a price. */
  key: string
  kind: 'draft' | 'template'
  /** "Quote #1004 · Jane Smith" or "Template · Spring Replacement". */
  place: string
  /** "Good · Standard", or "Option" when the option has no name. */
  optionLabel: string
  lineName: string
  /** The price on the line right now. */
  currentPrice: number
  /** The catalog price that would be copied. The number on the item, not a calculation. */
  nextPrice: number
}

/** A draft the price push may change. Signed quotes stay put even if status was left as draft. */
export function isPushableQuote(q: Pick<Quote, 'status' | 'approval'>) {
  return q.status === 'draft' && !q.approval
}

/** A stored price. Null, missing, and NaN are not 0. */
function statedPrice(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Same price to the cent. Both arguments are real prices. Never a price we store. */
function sameCatalogPrice(a: number, b: number) {
  return Math.round(a * 100) === Math.round(b * 100)
}

function lineSnap(li: LineItem) {
  return JSON.stringify({
    name: li.name, price: li.price, cost: li.cost, description: li.description,
    catalogId: li.catalogId, variantId: li.variantId, warrantyMonths: li.warrantyMonths,
  })
}

function lineKey(parentId: string, optionId: string, lineId: string) {
  return `${parentId}:${optionId}:${lineId}`
}

function draftPlace(q: Quote) {
  const who = q.customer?.name?.trim()
  return who ? `Quote #${q.number} · ${who}` : `Quote #${q.number}`
}

function templatePlace(t: Template) {
  const name = t.name?.trim()
  return name ? `Template · ${name}` : 'Template'
}

function optionLabel(o: QuoteOption) {
  return [o.tier, o.name].filter(Boolean).join(' · ') || 'Option'
}

function eachLinkedLine(
  quotes: Quote[],
  templates: Template[],
  next: CatalogItem,
  visit: (ctx: { parentId: string, place: string, kind: 'draft' | 'template', option: QuoteOption, line: LineItem }) => void,
) {
  const visitParent = (parentId: string, place: string, kind: 'draft' | 'template', options: unknown) => {
    for (const option of listedOptions<QuoteOption>(options)) {
      if (!Array.isArray(option.items)) continue
      for (const line of option.items) {
        if (!linksTo(line, next)) continue
        visit({ parentId, place, kind, option, line })
      }
    }
  }
  for (const q of quotes) {
    if (!isPushableQuote(q)) continue
    visitParent(q.id, draftPlace(q), 'draft', q.options)
  }
  for (const t of templates) visitParent(t.id, templatePlace(t), 'template', t.options)
}

/**
 * Linked draft and template lines to show in the chooser: a real price that
 * is not the old catalog price, and the catalog price for that line changed.
 * A line with no price is not listed.
 */
export function findHandSetLines(input: {
  next: CatalogItem
  previous?: CatalogItem
  quotes: Quote[]
  templates: Template[]
}): HandSetChoice[] {
  const { next, previous, quotes, templates } = input
  if (!previous) return []
  const out: HandSetChoice[] = []
  eachLinkedLine(quotes, templates, next, ({ parentId, place, kind, option, line }) => {
    const linePrice = statedPrice(line.price)
    const oldPrice = statedPrice(catalogLinePrice(line, previous))
    const nextPrice = statedPrice(catalogLinePrice(line, next))
    // No price on the line, no old price, or nothing to copy: not a choice.
    // A missing price is not 0, so it is not "at the catalog price" either.
    if (linePrice === undefined || oldPrice === undefined || nextPrice === undefined) return
    if (sameCatalogPrice(linePrice, oldPrice)) return
    // Description, cost, or warranty only: the old confirm pushes those.
    if (sameCatalogPrice(oldPrice, nextPrice)) return
    out.push({
      key: lineKey(parentId, option.id, line.id),
      kind,
      place,
      optionLabel: optionLabel(option),
      lineName: line.name,
      currentPrice: linePrice,
      nextPrice,
    })
  })
  return out
}

/**
 * Copy the catalog item onto linked draft and template lines.
 * With overwriteAll, every linked line takes the catalog price (the old confirm).
 * Otherwise a hand-set line keeps its price unless its key is in `overwrite`,
 * and still takes the catalog name, description, cost, and warranty term.
 * With dryRun, nothing is written. `changed` is how many options would change.
 * `lines` is how many linked lines would change.
 */
export function applyCatalogPush(input: {
  next: CatalogItem
  previous?: CatalogItem
  quotes: Quote[]
  templates: Template[]
  overwrite?: ReadonlySet<string>
  /** Copy the catalog price onto hand-set lines too. */
  overwriteAll?: boolean
  dryRun?: boolean
}): { changed: number, lines: number, handSet: HandSetChoice[] } {
  const handSet = findHandSetLines(input)
  const overwrite = input.overwrite ?? new Set<string>()
  let changed = 0
  let lines = 0
  const touch = (parentId: string, options: unknown) => {
    for (const o of listedOptions<QuoteOption>(options)) {
      if (!Array.isArray(o.items)) continue
      const before = JSON.stringify([o.items, o.warranty])
      const target = input.dryRun ? structuredClone(toRaw(o)) : o
      let used = false
      for (const li of target.items) {
        if (!linksTo(li, input.next)) continue
        const key = lineKey(parentId, target.id, li.id)
        const linePrice = statedPrice(li.price)
        // No price: not hand-set and not auto-updated. Leave it unless checked.
        if (linePrice === undefined) {
          if (!overwrite.has(key)) continue
          const beforeLine = lineSnap(li)
          refreshLine(li, input.next)
          if (lineSnap(li) !== beforeLine) lines++
          used = true
          continue
        }
        const oldPrice = input.previous ? statedPrice(catalogLinePrice(li, input.previous)) : undefined
        const handSetPrice = oldPrice !== undefined && !sameCatalogPrice(linePrice, oldPrice)
        const beforeLine = lineSnap(li)
        refreshLine(li, input.next)
        if (!input.overwriteAll && handSetPrice && !overwrite.has(key)) li.price = linePrice
        if (lineSnap(li) !== beforeLine) lines++
        used = true
      }
      if (used && input.next.warranty) target.warranty = input.next.warranty
      if (JSON.stringify([target.items, target.warranty]) !== before) changed++
    }
  }
  for (const q of input.quotes) {
    if (!isPushableQuote(q)) continue
    touch(q.id, q.options)
  }
  for (const t of input.templates) touch(t.id, t.options)
  return { changed, lines, handSet }
}
