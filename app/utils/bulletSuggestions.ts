// Quick-add suggestions for the "What the customer reads" bullets.
//
// Source: bullets this company already wrote on its own quotes and templates.
// Those are customer-facing and in the company's voice. Pricebook `description`
// fields are paragraphs written for the line item, not short bullets, and can
// name parts suppliers, so they are not used here. Nothing is invented.
import type { Quote, Template } from './types'
import { isWarrantyFeature } from './features'

/** Longest bullet worth a pill; longer ones read as paragraphs. */
export const MAX_BULLET_LENGTH = 60
export const MAX_SUGGESTIONS = 12

/** Suppliers and brands never named in customer-facing text. DuraMaster is allowed. */
const SUPPLIER_NAMES = /\b(liftmaster|chamberlain|genie|clopay|amarr|wayne[\s-]*dalton|overhead\s+door|raynor|craftsman|myq|martin\s+door|windsor|hormann|stanley|linear|marantec|sommer)\b/i

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/** True when a bullet is fit to suggest as a pill. */
export function isSuggestible(b: string): boolean {
  const t = b.trim()
  if (!t || t.length > MAX_BULLET_LENGTH) return false
  if (SUPPLIER_NAMES.test(t)) return false
  // The warranty badge is the one place a term is shown.
  if (isWarrantyFeature(t)) return false
  return true
}

/**
 * Bullets to offer as pills for one option: those used on the company's quotes
 * and templates, most used first (ties keep the most recent first), skipping
 * any already on the option (ignoring case and spacing).
 */
export function bulletSuggestions(
  current: string[],
  quotes: Pick<Quote, 'options' | 'createdAt'>[],
  templates: Pick<Template, 'options'>[] = [],
  limit = MAX_SUGGESTIONS,
): string[] {
  const have = new Set(current.map(norm).filter(Boolean))
  const counts = new Map<string, { text: string, n: number, order: number }>()
  let order = 0
  const add = (features: string[] | undefined) => {
    for (const f of features ?? []) {
      if (!isSuggestible(f)) continue
      const k = norm(f)
      const hit = counts.get(k)
      if (hit) hit.n++
      else counts.set(k, { text: f.trim().replace(/\s+/g, ' '), n: 1, order: order++ })
    }
  }
  const recent = [...quotes].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
  for (const q of recent) for (const o of q.options ?? []) add(o.features)
  for (const t of templates) for (const o of t.options ?? []) add(o.features)
  return [...counts.entries()]
    .filter(([k]) => !have.has(k))
    .map(([, v]) => v)
    .sort((a, b) => b.n - a.n || a.order - b.order)
    .slice(0, limit)
    .map((v) => v.text)
}
