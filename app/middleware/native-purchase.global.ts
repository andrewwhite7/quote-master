import { purchaseUiAllowed } from '~/utils/nativeApp'

/**
 * Apple 3.1.3(c): native shells exclude purchases. Enterprise / B2B services
 * are purchased by the organization outside the app. No purchase links in-app.
 *
 * - `/billing` stays on `/billing`. The page shows a status-only message when
 *   the plan is inactive (no link, no URL, no price) and sends an active plan
 *   home. Staying on `/billing` avoids a redirect loop with PR #239’s billing gate.
 * - Any other purchase-shaped path is sent to `/billing` on native.
 * - Web browsers: no-op (purchaseUiAllowed() is true).
 *
 * Subscribe / Manage billing buttons from #239 must also use
 * `purchaseUiAllowed()` / `usePurchaseUi()` so they never render in-app.
 */
export default defineNuxtRouteMiddleware((to) => {
  if (purchaseUiAllowed()) return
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

