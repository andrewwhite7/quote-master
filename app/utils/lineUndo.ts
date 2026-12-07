import type { LineItem } from '~/utils/types'

/** Put a removed line back at its old spot. Returns false if it is already there (double Undo). */
export function restoreLine(items: LineItem[], saved: LineItem, index: number): boolean {
  if (items.some((x) => x.id === saved.id)) return false
  items.splice(Math.min(index, items.length), 0, saved)
  return true
}
