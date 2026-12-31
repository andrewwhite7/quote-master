// iPhone Safari can blur the address field on touchstart and delay the click
// by ~300ms. The suggestion list used to close 150ms after blur, so the tap
// landed on nothing and the field kept the partial text.

export const ADDRESS_BLUR_CLOSE_MS = 400
export const ADDRESS_PICK_SLOP_PX = 12

export function addressPickMoved(dx: number, dy: number, slop = ADDRESS_PICK_SLOP_PX) {
  return dx * dx + dy * dy > slop * slop
}

const STREET_WORD: Record<string, string> = {
  st: 'street', street: 'street', rd: 'road', road: 'road', ave: 'avenue', avenue: 'avenue',
  dr: 'drive', drive: 'drive', ln: 'lane', lane: 'lane', blvd: 'boulevard', boulevard: 'boulevard',
  ct: 'court', court: 'court', hwy: 'highway', highway: 'highway',
}

function streetKey(address: string): string {
  const line = address.split(',')[0] ?? ''
  return line.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
    .map((word) => STREET_WORD[word] ?? word).join(' ')
}

/**
 * Place Details sometimes returns a different street than the suggestion the
 * person tapped. Keep the tapped text in that case. A details result that
 * only adds the ZIP or expands "St" to "Street" is still used.
 */
export interface AddressListBox {
  place: 'below' | 'above'
  maxHeight: number
}

/**
 * Keep the suggestion list inside the visible area above the tab bar and any
 * docked action bar. Flip above the field when there is more room there.
 * The returned maxHeight is the room on that side. The field then sizes the
 * list to the rows that fit, so five suggestions stay fully visible when
 * that room is enough.
 */
export function addressListBox(opts: {
  fieldTop: number
  fieldBottom: number
  viewportHeight: number
  reservedBottom: number
  reservedTop?: number
  gap?: number
  preferredMax?: number
}): AddressListBox {
  const gap = opts.gap ?? 4
  const preferred = opts.preferredMax ?? 280
  const reservedTop = opts.reservedTop ?? 0
  const floor = opts.viewportHeight - Math.max(0, opts.reservedBottom)
  const below = Math.max(0, floor - opts.fieldBottom - gap)
  const above = Math.max(0, opts.fieldTop - reservedTop - gap)
  if (below >= 120 || below >= above) {
    return { place: 'below', maxHeight: Math.max(96, below || preferred) }
  }
  return { place: 'above', maxHeight: Math.max(96, above || preferred) }
}

/** How much of the next suggestion to leave visible when the list must scroll. */
export const ADDRESS_LIST_PEEK_PX = 20
const ADDRESS_LIST_PEEK_MIN_PX = 12

/**
 * Size the open list to whole suggestion rows. When every row fits, use that
 * height (and the Google credit if it fits too) so the list does not scroll.
 * When the viewport is short, keep complete rows and a peek of the next one
 * so the cut-off row is obvious.
 */
export function addressListContentHeight(opts: {
  suggestionBottoms: number[]
  creditBottom?: number
  maxHeight: number
  peekPx?: number
}): number {
  const bottoms = opts.suggestionBottoms
  const maxHeight = Math.max(0, opts.maxHeight)
  if (!bottoms.length) return maxHeight
  const last = bottoms[bottoms.length - 1]!
  if (last <= maxHeight) {
    if (opts.creditBottom != null && opts.creditBottom <= maxHeight) return opts.creditBottom
    return last
  }
  const peek = opts.peekPx ?? ADDRESS_LIST_PEEK_PX
  let complete = 0
  let previous = 0
  for (const bottom of bottoms) {
    if (bottom > maxHeight) break
    previous = complete
    complete = bottom
  }
  if (complete <= 0) return maxHeight
  const roomAfter = maxHeight - complete
  if (roomAfter >= ADDRESS_LIST_PEEK_MIN_PX || previous <= 0) {
    return Math.min(maxHeight, complete + Math.max(peek, roomAfter))
  }
  return Math.min(maxHeight, previous + peek)
}

export function addressFromDetails(suggestion: string, formatted: string): string {
  const picked = suggestion.trim()
  const detail = formatted.trim()
  if (!detail) return picked
  if (!picked) return detail
  const a = streetKey(picked)
  const b = streetKey(detail)
  if (!a || !b || a === b) return detail
  return picked
}
