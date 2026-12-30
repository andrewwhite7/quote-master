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
