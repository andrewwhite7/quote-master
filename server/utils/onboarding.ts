/** Company name: trimmed, 1 to 80 characters. Returns '' when unusable. */
export function cleanCompanyName(raw: unknown): string {
  const n = String(raw ?? '').replace(/\s+/g, ' ').trim()
  return n.length >= 1 && n.length <= 80 ? n : ''
}
