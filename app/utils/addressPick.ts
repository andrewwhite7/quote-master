// iPhone Safari can blur the address field on touchstart and delay the click
// by ~300ms. The suggestion list used to close 150ms after blur, so the tap
// landed on nothing and the field kept the partial text.

export const ADDRESS_BLUR_CLOSE_MS = 400
export const ADDRESS_PICK_SLOP_PX = 12

export function addressPickMoved(dx: number, dy: number, slop = ADDRESS_PICK_SLOP_PX) {
  return dx * dx + dy * dy > slop * slop
}
