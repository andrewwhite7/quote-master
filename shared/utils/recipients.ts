/**
 * Recipient list for the quote send confirmation. Shared by the page and the
 * server so both apply the same rules.
 */
export const MAX_RECIPIENTS = 10
export const looksLikeEmail = (s: unknown): s is string =>
  typeof s === 'string' && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)

/** Trim, lowercase and drop duplicates. Keeps first-seen order. */
export function normalizeRecipients(list: unknown[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of list) {
    const e = String(raw ?? '').trim().toLowerCase()
    if (e && !seen.has(e)) { seen.add(e); out.push(e) }
  }
  return out
}

/**
 * Accepts the old `to: string` or a list. Returns clean recipients, or an
 * error message when the list is empty, too long, or has a bad address.
 */
export function parseRecipients(input: unknown): { ok: true, to: string[] } | { ok: false, error: string } {
  const list = normalizeRecipients(Array.isArray(input) ? input : [input])
  if (!list.length) return { ok: false, error: 'Add a valid email for the customer first' }
  if (list.length > MAX_RECIPIENTS) return { ok: false, error: `Send to at most ${MAX_RECIPIENTS} emails at a time` }
  const bad = list.find((e) => !looksLikeEmail(e))
  if (bad) return { ok: false, error: `“${bad.slice(0, 60)}” is not a valid email` }
  return { ok: true, to: list }
}
