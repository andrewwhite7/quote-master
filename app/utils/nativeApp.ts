import { Capacitor } from '@capacitor/core'

/**
 * True when the UI is running inside the iOS/Android Capacitor shell.
 * False in every normal browser (including the installed PWA).
 *
 * Keep purchase and subscription UI behind `purchaseUiAllowed()` so the
 * native apps keep purchases outside the app (Apple 3.1.3(c) enterprise / B2B services,
 * purchased by the organization outside the app, and the Play equivalent).
 */
export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/**
 * Central gate for Subscribe / Manage billing / Checkout / portal links.
 * Web and PWA: true. Capacitor iOS/Android: false.
 * PR #239 (and any later billing UI) should use this — never invent a second check.
 */
export function purchaseUiAllowed(): boolean {
  return !isNativeApp()
}
