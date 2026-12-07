// Quote validity: "valid for N days" from the quote's issue date.
// Shared by the app and the server so both agree on the cutoff.
export const DAY_MS = 24 * 60 * 60 * 1000

export function expiryDate(issuedAt: string, validDays: number): Date {
  const issued = new Date(issuedAt)
  const days = Number.isFinite(validDays) && validDays > 0 ? validDays : 30
  return new Date(issued.getTime() + days * DAY_MS)
}

export const expiresAt = (issuedAt: string, validDays: number) => expiryDate(issuedAt, validDays).toISOString()

/** Expired at `now`. Invalid dates never expire (they're a data problem, not a refusal). */
export function isExpired(issuedAt: string, validDays: number, now: Date = new Date()): boolean {
  const end = expiryDate(issuedAt, validDays)
  return !Number.isNaN(end.getTime()) && now.getTime() > end.getTime()
}

/**
 * The quotes list shows Expired for a draft or sent quote past its valid-until
 * date, and only when nobody has approved it. Same rule as the editor.
 */
export function showsExpiredBadge(
  q: { approval?: unknown, status: string, createdAt: string },
  validDays: number,
  now: Date = new Date(),
): boolean {
  return !q.approval && (q.status === 'draft' || q.status === 'sent') && isExpired(q.createdAt, validDays, now)
}

export const isPast = (iso: string, now: Date = new Date()) => {
  const t = new Date(iso).getTime()
  return !Number.isNaN(t) && now.getTime() > t
}

export function expiryLabel(issuedAt: string, validDays: number): string {
  const d = expiryDate(issuedAt, validDays)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}
