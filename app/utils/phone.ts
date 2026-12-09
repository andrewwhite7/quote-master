/**
 * The one tel: link for Call buttons, quotes, the pay page, and confirmation
 * email. Display the original phone string (extension included). This value
 * is only the href.
 *
 * An extension is taken off the dialed digits and sent as RFC 3966 `;ext=`.
 * `469-238-1831x123` becomes `tel:+14692381831;ext=123`. A plain 10-digit
 * number becomes `tel:+1` plus those digits. A number that already starts
 * with + is kept. Anything else is the plain digits.
 *
 * Markers, at the end of the string: x123, x with no space, ext 123,
 * ext. 123, extension 123, #123, ;ext=, or a trailing comma pause.
 * The marker has to follow a digit, so a word like "fax" is not an extension.
 * `\b` is wrong here: `1` and `x` are both word characters, so `1831x123`
 * has no word boundary and the extension digits get dialed.
 */
const EXTENSION = /(?:;\s*ext\s*=|(?<=[\d)])\s*(?:extension|ext)\.?\s*|(?<=[\d)])\s*x\s*|(?<=[\d)])\s*#\s*|(?<=\d),\s*)(\d+)\s*$/i

function extensionOf(raw: string): { main: string, ext: string } | null {
  const found = raw.match(EXTENSION)
  const ext = found?.[1]
  if (!found || found.index == null || !ext) return null
  // A comma is a pause only when the part before it is already a full number.
  // `469,238,1831` is one number, not an extension of 1831.
  if (found[0].trimStart().startsWith(',')) {
    const mainDigits = raw.slice(0, found.index).replace(/\D/g, '')
    if (mainDigits.length < 10 || ext.length > 6) return null
  }
  return { main: raw.slice(0, found.index), ext }
}

export function callUrl(phone: string): string {
  const raw = (phone || '').trim()
  if (!raw) return ''
  const found = extensionOf(raw)
  const main = found ? found.main : raw
  let num = main.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '')
  if (!/\d/.test(num)) return ''
  if (!num.startsWith('+')) {
    if (/^\d{10}$/.test(num)) num = `+1${num}`
    else if (/^1\d{10}$/.test(num)) num = `+${num}`
  }
  return `tel:${num}${found ? `;ext=${found.ext}` : ''}`
}

/** Text-message link for the same number, without the extension. '' when there is no usable number. */
export function textUrl(phone: string): string {
  const tel = callUrl(phone)
  if (!tel) return ''
  return `sms:${tel.slice(4).split(';')[0]}`
}
