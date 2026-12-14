import { endSignIn, initStore } from '~/composables/useStore'
import { afterSignInRoute } from '~/utils/onboardingRoute'

// Email codes, native Apple and OAuth callbacks must all check the verified
// identity before opening a company store or offering to create a company.
export function useFinishSignIn() {
  const { load, session, signOut } = useSession()
  const router = useRouter()

  return async (next?: unknown) => {
    let member: Awaited<ReturnType<typeof load>>
    try {
      member = await load({ afterSignIn: true })
    } finally {
      endSignIn()
    }
    if (!member && session.error) {
      const message = session.error
      await signOut()
      return message
    }
    if (member) await initStore(member)
    await router.replace(afterSignInRoute(member, next))
    return null
  }
}
