import type { CatalogItem, LineItem } from './types'
import { lineFromCatalog } from './helpers'

/** One row in the draft picker. A price-range item is one row per option. */
export interface DraftChoice {
  /** Catalog id, or catalog id plus the option id. Never a list index. */
  key: string
  label: string
  catalogId: string
  variantId?: string
}

export function choiceKey(catalogId: string, variantId?: string) {
  return variantId ? `${catalogId}\t${variantId}` : catalogId
}

/** Every price here is the catalog number, or that option's number. */
export function catalogChoices(catalog: CatalogItem[]): DraftChoice[] {
  const choices: DraftChoice[] = []
  for (const item of catalog) {
    if (item.variants?.length) {
      for (const variant of item.variants) {
        if (typeof variant.price !== 'number' || !Number.isFinite(variant.price)) continue
        choices.push({
          key: choiceKey(item.id, variant.id),
          label: lineFromCatalog(item, variant.id).name,
          catalogId: item.id,
          variantId: variant.id,
        })
      }
    } else if (typeof item.price === 'number' && Number.isFinite(item.price)) {
      choices.push({
        key: choiceKey(item.id),
        label: lineFromCatalog(item).name,
        catalogId: item.id,
      })
    }
  }
  return choices
}

export function filterChoices(choices: DraftChoice[], query: string): DraftChoice[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return choices
  return choices.filter(choice => choice.label.toLowerCase().includes(needle))
}

/**
 * The line for a picker key. Lookup is by that key, not by the row's place
 * in a filtered or sorted list.
 */
export function lineForChoice(catalog: CatalogItem[], key: string): LineItem | undefined {
  const choice = catalogChoices(catalog).find(item => item.key === key)
  if (!choice) return undefined
  const item = catalog.find(entry => entry.id === choice.catalogId)
  if (!item) return undefined
  return lineFromCatalog(item, choice.variantId)
}

export interface DraftPickLine {
  id: string
  catalogId: string
  variantId?: string
  name: string
  description?: string
  qty: number
  price: number
  cost?: number
}

export function lineFromPick(catalog: CatalogItem[], key: string, id: string): DraftPickLine | undefined {
  const line = lineForChoice(catalog, key)
  if (!line?.catalogId) return undefined
  return {
    id,
    catalogId: line.catalogId,
    ...(line.variantId ? { variantId: line.variantId } : {}),
    name: line.name,
    ...(line.description ? { description: line.description } : {}),
    qty: 1,
    price: line.price,
    ...(line.cost !== undefined ? { cost: line.cost } : {}),
  }
}

/** Appends exactly one line for one pick. A second call with the same key appends another line. */
export function appendPick(lines: DraftPickLine[], catalog: CatalogItem[], key: string, id: string): boolean {
  const line = lineFromPick(catalog, key, id)
  if (!line) return false
  lines.push(line)
  return true
}
