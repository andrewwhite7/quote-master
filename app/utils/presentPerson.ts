/** True when a stored label is an email address rather than a person's name. */
export function looksLikeEmail(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const text = value.trim()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)
}

/**
 * Show a person cleanly on schedule rows and lists.
 * An email is not a name: use the local part so "andrewj@…" does not leak
 * across a truncated address line. Empty values use the fallback.
 */
export function presentPerson(value: unknown, fallback = 'Unassigned'): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return fallback
  if (!looksLikeEmail(text)) return text
  const local = text.split('@')[0]?.trim()
  return local || fallback
}
