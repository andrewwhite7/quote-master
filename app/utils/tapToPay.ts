import { Capacitor } from '@capacitor/core'
import { isNativeApp } from './nativeApp'

/** Tap to Pay is iPhone-only in this release. Hidden on web, PWA, Android, and iPad. */
export function tapToPayOffered(): boolean {
  try {
    if (!isNativeApp() || Capacitor.getPlatform() !== 'ios') return false
    const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
    if (/iPad/i.test(ua)) return false
    if (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return false
    return /iPhone/i.test(ua) || Capacitor.getPlatform() === 'ios'
  } catch {
    return false
  }
}

export function tapToPayErrorMessage(error: unknown): string {
  const e = (error ?? {}) as { message?: string, code?: string, declineCode?: string }
  const code = `${e.code ?? ''} ${e.declineCode ?? ''} ${e.message ?? ''}`.toLowerCase()
  if (/cancel/.test(code)) return 'Tap canceled. You can try again or enter the card instead.'
  if (/declin/.test(code) || e.declineCode) return 'Card declined. Try another card, or enter the card instead.'
  if (/network|offline|internet|timed? ?out/.test(code)) return 'No connection. Reconnect and check whether the payment went through before trying again.'
  if (/location/.test(code)) return 'Allow Location for SquatchFlow in Settings, then try Tap to Pay again.'
  if (/passcode/.test(code)) return 'Set a passcode on this iPhone to use Tap to Pay.'
  if (/unsupported|not.?supported|os version/.test(code)) return 'This iPhone cannot take Tap to Pay. Enter the card or send a pay link.'
  return e.message || 'Tap to Pay did not finish. Check the invoice before trying again.'
}
