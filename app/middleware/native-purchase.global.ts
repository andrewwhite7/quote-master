import { isNativeApp, purchaseUiAllowed } from '~/utils/nativeApp'

/**
 * Apple 3.1.3(b): native shells are sign-in only.
 *
 * - `/billing` stays on `/billing`; `app/pages/billing.vue` renders the
 *   neutral “Manage your subscription on the web” message (no link/button).
 *   Staying on `/billing` avoids a redirect loop with PR #239’s billing gate.
 * - Any other purchase-shaped path is sent to `/billing` on native.
 * - Web browsers: no-op (purchaseUiAllowed() is true).
 *
 * Subscribe / Manage billing buttons from #239 must also use
 * `purchaseUiAllowed()` / `usePurchaseUi()` so they never render in-app.
 */
export default defineNuxtRouteMiddleware((to) => {
  if (!isNativeApp() || purchaseUiAllowed()) return
  if (to.path === '/billing') return
  // Future checkout / portal return paths — keep them inside the neutral page.
  if (
    to.path.startsWith('/billing/')
    || to.path === '/subscribe'
    || to.path.startsWith('/subscribe/')
  ) {
    return navigateTo({ path: '/billing', replace: true })
  }
})
