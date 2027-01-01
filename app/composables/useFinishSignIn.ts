import { endSignIn, initStore } from '~/composables/useStore'
import { afterSignInRoute } from '~/utils/onboardingRoute'
import { queryOrgId } from '~/utils/orgSession'
import { clearDeadSessionNotice } from '~/utils/deadSession'

// Email codes, native Apple and OAuth callbacks must all check the verified
// identity before opening a company store or offering to create a company.
export function useFinishSignIn() {
  const { load, session, signOut } = useSession()
  const router = useRouter()

  return async (next?: unknown, orgId?: unknown) => {
    let member: Awaited<ReturnType<typeof load>>
    try {
      member = await load({ afterSignIn: true, preferredOrgId: queryOrgId(orgId) || undefined })
    } finally {
      endSignIn()
    }
    if (!member && session.error) {
      const message = session.error
      await signOut()
      return message
    }
    // Email, password, Google, and Apple all finish here. Drop the stale
    // session-expired notice so the next visit to sign-in does not show it.
    clearDeadSessionNotice()
    if (member) await initStore(member)
    await router.replace(afterSignInRoute(member, next))
    return null
  }
}
