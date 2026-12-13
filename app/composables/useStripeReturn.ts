import { stripeReturnMessage, type StripeStatus } from '~/utils/stripeConnectStatus'

/**
 * Entry pages call this after Stripe sends the user back (?stripe=return|refresh).
 * `return`: refresh status in place, toast once, then drop `stripe` from the query
 * (other params such as step=4 stay) so a reload doesn't repeat the message.
 * `refresh` (expired link) is handled by the page that owns the Connect button.
 */
export function useStripeReturn(refresh: () => Promise<StripeStatus | null>) {
  const route = useRoute()
  const router = useRouter()
  const toast = useToast()
  async function handle() {
    if (route.query.stripe !== 'return') return false
    const status = await refresh()
    const ok = stripeReturnMessage(status) === 'You’re connected'
    toast.add({ title: stripeReturnMessage(status), color: ok ? 'success' : 'warning', icon: ok ? 'i-lucide-circle-check' : 'i-lucide-clock' })
    const { stripe: _drop, ...rest } = route.query
    await router.replace({ path: route.path, query: rest })
    return true
  }
  return { handle }
}
