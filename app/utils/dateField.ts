// Shared date-field behavior. The calendar is an in-page dialog on every
// device. iPhone WKWebView dismisses a native <input type="date"> opened with
// showPicker() on a hidden input: the tap that opened it then focuses the
// visible text field, the date input blurs, and the picker closes at once.

export type FieldGesture = 'type' | 'open' | 'close-to-type'

/**
 * What a press on the text field should do.
 * A mouse click always types. A finger tap opens the calendar, unless the
 * field is already being typed in. A finger tap while the calendar is open
 * closes it and types.
 */
export function fieldGesture(pointerType: string, editing: boolean, calendarOpen: boolean): FieldGesture {
  if (pointerType === 'mouse') return 'type'
  if (editing) return 'type'
  if (calendarOpen) return 'close-to-type'
  return 'open'
}

/** YYYY-MM-DD, or '' when empty, or null when the text is not a real date. */
export function parseDate(value: string): string | null {
  const s = value.trim()
  if (!s) return ''
  const pad = (n: string | number) => String(n).padStart(2, '0')
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  let y: string, mo: string, d: string
  if (m) { y = m[1]!; mo = m[2]!; d = m[3]! }
  else {
    m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
    if (!m) return null
    mo = m[1]!; d = m[2]!; y = m[3]!
  }
  const iso = `${y}-${pad(mo)}-${pad(d)}`
  const dt = new Date(`${iso}T12:00:00`)
  return !Number.isNaN(dt.getTime()) && dt.getFullYear() === Number(y) && dt.getMonth() === Number(mo) - 1 && dt.getDate() === Number(d) ? iso : null
}

export interface AnchorBox { top: number, right: number, bottom: number, left: number }
export interface Viewport { width: number, height: number }
export interface CalendarBox { top: number, left: number, width: number, maxHeight: number }

/** Desktop calendar matches the original 304px popover. Touch width fits 44px days plus the border. */
export const CALENDAR_WIDTH = { fine: 304, coarse: 346 } as const
const CALENDAR_ESTIMATED_HEIGHT = { fine: 340, coarse: 440 } as const
const MARGIN = 8

/**
 * Fixed position for the calendar, anchored to the field's right edge.
 * Opens below when there is room, otherwise above. Stays inside the viewport
 * so a sheet or the tab bar cannot clip the days.
 */
export function placeCalendar(anchor: AnchorBox, viewport: Viewport, coarse: boolean): CalendarBox {
  const width = Math.min(coarse ? CALENDAR_WIDTH.coarse : CALENDAR_WIDTH.fine, Math.max(160, viewport.width - MARGIN * 2))
  let left = anchor.right - width
  left = Math.max(MARGIN, Math.min(left, viewport.width - width - MARGIN))
  const estimated = coarse ? CALENDAR_ESTIMATED_HEIGHT.coarse : CALENDAR_ESTIMATED_HEIGHT.fine
  const below = viewport.height - anchor.bottom - MARGIN
  const above = anchor.top - MARGIN
  let top: number
  let maxHeight: number
  if (below >= estimated || below >= above) {
    top = anchor.bottom + 4
    maxHeight = Math.max(160, viewport.height - top - MARGIN)
  } else {
    maxHeight = Math.max(160, Math.min(estimated, above - 4))
    top = anchor.top - 4 - maxHeight
    if (top < MARGIN) {
      top = MARGIN
      maxHeight = Math.max(160, anchor.top - MARGIN - 4)
    }
  }
  return {
    top: Math.round(top),
    left: Math.round(left),
    width: Math.round(width),
    maxHeight: Math.round(maxHeight),
  }
}
