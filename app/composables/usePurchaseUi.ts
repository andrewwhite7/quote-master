import { isNativeApp, purchaseUiAllowed } from '~/utils/nativeApp'

/**
 * Reactive purchase/subscription UI gate for templates and #239 billing screens.
 * Prefer `purchaseUiAllowed` in `v-if` around Subscribe / Manage billing buttons.
 * Route `/billing` is also redirected on native by `native-purchase.global.ts`.
 */
export function usePurchaseUi() {
  const native = computed(() => isNativeApp())
  const allowed = computed(() => purchaseUiAllowed())
  return {
    isNativeApp: native,
    purchaseUiAllowed: allowed,
  }
}
