// Display mapping for the company's Stripe Connect status (Settings card now;
// #305's onboarding Step 4 and Today checklist reuse it). Pure: no I/O.
export type StripeState = 'not_connected' | 'incomplete' | 'ready' | 'restricted'
export interface StripeStatus {
  state: StripeState
  chargesEnabled: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  usingPlatformAccount: boolean
}
export type StripeDisplayState = 'not_connected' | 'incomplete' | 'ready' | 'restricted' | 'payouts_paused'
export type StripeButtonAction = 'connect' | 'dashboard' | null

export interface StripeDisplay {
  state: StripeDisplayState
  label: string
  icon: string
  color: 'neutral' | 'warning' | 'success' | 'error'
  copy: string
  /** null: no button. */
  button: string | null
  /** 'connect' calls the onboard endpoint; 'dashboard' opens Stripe's Standard Dashboard. */
  action: StripeButtonAction
}

export const STRIPE_DASHBOARD_URL = 'https://dashboard.stripe.com'
export const STRIPE_NATIVE_NOTE = 'Finish connecting online payments on the SquatchFlow website (app.squatchflow.com).'
export const STRIPE_EXPECTATION = 'Takes about 5 minutes. Have your bank and business details ready. You’ll go to Stripe to finish setup.'
export const STRIPE_RETURN_OK = 'You’re connected'
export const STRIPE_RETURN_PENDING = 'Setup isn’t finished yet'

/** Where Stripe may send the user back to. Exact match only (no open redirect). */
export const STRIPE_ENTRY_POINTS = ['/settings', '/', '/onboarding?step=4'] as const
export type StripeEntryPoint = typeof STRIPE_ENTRY_POINTS[number]

export function safeEntryPoint(value: unknown): StripeEntryPoint {
  return typeof value === 'string' && (STRIPE_ENTRY_POINTS as readonly string[]).includes(value) ? value as StripeEntryPoint : '/settings'
}

/** `stripe=return|refresh` appended to an allowed entry point. */
export function stripeReturnPath(entry: unknown, kind: 'return' | 'refresh'): string {
  const path = safeEntryPoint(entry)
  return `${path}${path.includes('?') ? '&' : '?'}stripe=${kind}`
}

/** The settings card shows only with the runtime flag on (default off). */
export function stripeCardVisible(flag: unknown): boolean {
  return flag === true || flag === 'true'
}

export function stripeDisplay(status: StripeStatus | null | undefined): StripeDisplay {
  const st = status?.state
  // Charges on, payouts off: never "Connected" (display only; routing is unchanged).
  if (status && st !== 'not_connected' && status.chargesEnabled && !status.payoutsEnabled) {
    return {
      state: 'payouts_paused', label: 'Action needed', icon: 'i-lucide-triangle-alert', color: 'warning',
      copy: 'Card payments are on, but Stripe has paused payouts to your bank.',
      button: 'Open Stripe Dashboard', action: 'dashboard',
    }
  }
  if (st === 'ready') {
    return {
      state: 'ready', label: 'Connected', icon: 'i-lucide-circle-check', color: 'success',
      copy: 'Customers can pay invoices by card. Payments go straight to your bank account.',
      button: 'Open Stripe Dashboard', action: 'dashboard',
    }
  }
  if (st === 'restricted') {
    return {
      state: 'restricted', label: 'Action needed', icon: 'i-lucide-triangle-alert', color: 'error',
      copy: 'Stripe has paused card payments for your account. Open Stripe to see what’s needed.',
      button: 'Open Stripe', action: 'dashboard',
    }
  }
  if (st === 'incomplete') {
    return {
      state: 'incomplete', label: 'Setup incomplete', icon: 'i-lucide-clock', color: 'warning',
      copy: 'Stripe needs a few more details before you can take card payments.',
      button: 'Continue setup', action: 'connect',
    }
  }
  return {
    state: 'not_connected', label: 'Not connected', icon: 'i-lucide-circle-dashed', color: 'neutral',
    copy: 'Connect your Stripe account so customers can pay invoices by card. Payments go straight to your bank account.',
    button: 'Connect Stripe', action: 'connect',
  }
}

/** The message after Stripe sends the user back. */
export function stripeReturnMessage(status: StripeStatus | null | undefined): string {
  return status?.state === 'ready' ? STRIPE_RETURN_OK : STRIPE_RETURN_PENDING
}
