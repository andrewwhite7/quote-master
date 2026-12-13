// Where a signed-in person goes. Pure, so it is unit tested (tests/unit/onboardingRoute.test.ts).
//
// - Active membership  -> where they were going (`next`), else Today.
// - No membership      -> /onboarding (the self-serve wizard).
// - /onboarding itself -> members are sent to Today, except the owner of a
//   company whose setup wizard is not finished (they resume).

export interface RouteMember {
  role: 'owner' | 'admin' | 'tech'
  /** The company was created by onboarding and the wizard is not finished. */
  wizardUnfinished?: boolean
}

/** Only same-site paths are allowed as a return address. */
export function safeNext(next: unknown): string {
  const n = typeof next === 'string' ? next : ''
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/onboarding') && !n.startsWith('/signup') ? n : '/'
}

/** After any sign-in (email code, Google, /confirm, QA token). */
export function afterSignInRoute(member: RouteMember | null, next?: unknown): string {
  return member ? safeNext(next) : '/onboarding'
}

/** May this person see /onboarding? Returns null when yes, else where to send them. */
export function onboardingGuard(hasAuthSession: boolean, member: RouteMember | null): string | null {
  if (!hasAuthSession) return '/signup'
  if (!member) return null
  return member.role === 'owner' && member.wizardUnfinished ? null : '/'
}
