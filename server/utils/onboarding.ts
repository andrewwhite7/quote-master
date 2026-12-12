/** Company name: trimmed, 1 to 80 characters. Returns '' when unusable. */
export function cleanCompanyName(raw: unknown): string {
  const n = String(raw ?? '').replace(/\s+/g, ' ').trim()
  return n.length >= 1 && n.length <= 80 ? n : ''
}

export const NOT_ON_TEAM_MESSAGE = 'This account is not on a team. Ask your admin to add you back.'

/**
 * Where Stripe Connect onboarding returns, by entry point. Allowlist only: a
 * raw URL from the client is never used (open redirect). For #308's
 * POST /api/stripe/connect/onboard `from` field.
 */
export function connectReturnPath(from: unknown): string {
  return from === 'onboarding' ? '/onboarding?step=4' : '/settings'
}

interface MembersQuery { from: (table: string) => { select: (cols: string) => { eq: (col: string, v: string) => PromiseLike<{ data: unknown }> } } }

/**
 * True when the user has membership rows but none is active (removed from a
 * team). Runs with the service client, so no RLS policy has to be loosened.
 */
export async function isRemovedMember(db: MembersQuery, userId: string): Promise<boolean> {
  const { data } = await db.from('members').select('active').eq('user_id', userId)
  const rows = (data ?? []) as { active: boolean }[]
  return rows.length > 0 && !rows.some((r) => r.active)
}
