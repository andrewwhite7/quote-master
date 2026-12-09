import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => false),
  },
}))

import { Capacitor } from '@capacitor/core'
import { isNativeApp, purchaseUiAllowed } from '../../app/utils/nativeApp'

describe('isNativeApp / purchaseUiAllowed', () => {
  afterEach(() => {
    vi.mocked(Capacitor.isNativePlatform).mockReset()
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false)
  })

  it('is false in a normal browser, so purchase UI stays allowed', () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false)
    expect(isNativeApp()).toBe(false)
    expect(purchaseUiAllowed()).toBe(true)
  })

  it('is true inside Capacitor, and purchase UI is hidden', () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true)
    expect(isNativeApp()).toBe(true)
    expect(purchaseUiAllowed()).toBe(false)
  })

  it('treats a Capacitor throw as non-native (web-safe)', () => {
    vi.mocked(Capacitor.isNativePlatform).mockImplementation(() => {
      throw new Error('no bridge')
    })
    expect(isNativeApp()).toBe(false)
    expect(purchaseUiAllowed()).toBe(true)
  })
})
