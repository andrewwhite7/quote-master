import type { Membership } from '~/composables/useSession'

export const ACTIVE_ORG_KEY = 'qm.activeOrgId'
export const MEMBERSHIPS_KEY = 'qm.memberships'

/** True when a finished request still belongs to the company on screen. */
export function sameActiveOrg(capturedOrgId: string, currentOrgId?: string | null): boolean {
  return !!capturedOrgId && capturedOrgId === currentOrgId
}

/** Query values from Vue Router can be a string or a list. */
export function queryOrgId(raw: unknown): string {
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Pick the company to open. Invite links win, then the company this device
 * last used, then the oldest active membership.
 */
export function pickMembership(
  memberships: Membership[],
  preferredOrgId?: string | null,
  storedOrgId?: string | null,
): Membership | null {
  if (!memberships.length) return null
  const preferred = preferredOrgId?.trim()
  if (preferred) {
    const match = memberships.find((m) => m.orgId === preferred)
    if (match) return match
  }
  const stored = storedOrgId?.trim()
  if (stored) {
    const match = memberships.find((m) => m.orgId === stored)
    if (match) return match
  }
  return memberships[0] ?? null
}

export function readStoredOrgId(): string {
  try {
    return localStorage.getItem(ACTIVE_ORG_KEY)?.trim() || ''
  } catch {
    return ''
  }
}

export function writeStoredOrgId(orgId: string): void {
  try {
    if (orgId) localStorage.setItem(ACTIVE_ORG_KEY, orgId)
    else localStorage.removeItem(ACTIVE_ORG_KEY)
  } catch { /* private mode */ }
}

export function readCachedMemberships(): Membership[] {
  try {
    const raw = JSON.parse(localStorage.getItem(MEMBERSHIPS_KEY) || '[]')
    return Array.isArray(raw) ? raw as Membership[] : []
  } catch {
    return []
  }
}

export function writeCachedMemberships(memberships: Membership[]): void {
  try {
    localStorage.setItem(MEMBERSHIPS_KEY, JSON.stringify(memberships))
  } catch { /* private mode */ }
}

export function clearOrgSessionCache(): void {
  try {
    localStorage.removeItem(ACTIVE_ORG_KEY)
    localStorage.removeItem(MEMBERSHIPS_KEY)
  } catch { /* private mode */ }
}

/** Keep invite `org` (and email) on the confirm/login round trip. */
export function signInQuery(opts: { next?: unknown, org?: unknown, email?: unknown, error?: unknown }): Record<string, string> {
  const query: Record<string, string> = {}
  const next = typeof opts.next === 'string' ? opts.next : ''
  const org = queryOrgId(opts.org)
  const email = typeof opts.email === 'string' ? opts.email : ''
  const error = typeof opts.error === 'string' ? opts.error : ''
  if (next) query.next = next
  if (org) query.org = org
  if (email) query.email = email
  if (error) query.error = error
  return query
}
