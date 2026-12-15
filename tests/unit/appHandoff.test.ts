import { describe, expect, it } from 'vitest'
import { appHandoffVisible } from '~/utils/appHandoff'

const web = { native: false, ios: false, android: false }

describe('appHandoffVisible', () => {
  it('is off by default: no card on any platform', () => {
    expect(appHandoffVisible({}, { ...web, android: true })).toBe(false)
    expect(appHandoffVisible({}, { ...web, ios: true })).toBe(false)
    expect(appHandoffVisible({ appHandoffEnabled: false, iosStoreLive: true }, { ...web, ios: true })).toBe(false)
  })
  it('shows on Android once enabled', () => {
    expect(appHandoffVisible({ appHandoffEnabled: true }, { ...web, android: true })).toBe(true)
  })
  it('hides on iOS until the store listing is live', () => {
    expect(appHandoffVisible({ appHandoffEnabled: true }, { ...web, ios: true })).toBe(false)
    expect(appHandoffVisible({ appHandoffEnabled: true, iosStoreLive: true }, { ...web, ios: true })).toBe(true)
  })
  it('never shows on desktop or in the native app', () => {
    expect(appHandoffVisible({ appHandoffEnabled: true, iosStoreLive: true }, web)).toBe(false)
    expect(appHandoffVisible({ appHandoffEnabled: true, iosStoreLive: true }, { native: true, ios: true, android: false })).toBe(false)
  })
})

describe('nuxt config', () => {
  it('defaults both flags off and has no global Smart App Banner', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('nuxt.config.ts', 'utf8')
    expect(src).toContain('appHandoffEnabled: false')
    expect(src).toContain('iosStoreLive: false')
    expect(src).not.toContain('apple-itunes-app')
  })
})
