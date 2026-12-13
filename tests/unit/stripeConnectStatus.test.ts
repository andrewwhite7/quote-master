import { describe, expect, it } from 'vitest'
import {
  safeEntryPoint, stripeCardVisible, stripeDisplay, stripeReturnMessage, stripeReturnPath, type StripeStatus,
} from '../../app/utils/stripeConnectStatus'

const st = (o: Partial<StripeStatus>): StripeStatus => ({ state: 'not_connected', chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false, usingPlatformAccount: false, ...o })

describe('entry-point allowlist', () => {
  it('accepts exactly the three entry points', () => {
    for (const p of ['/settings', '/', '/onboarding?step=4']) expect(safeEntryPoint(p)).toBe(p)
  })
  it.each([
    undefined, null, '', 42, {}, 'https://evil.test', '//evil.test', '/\\evil.test', '/settings?x=1', '/settings/', '/onboarding', '/onboarding?step=3',
    '/onboarding?step=4&x=1', '/onboarding?step=4#x', ' /settings', '/Settings', '/?stripe=return', 'javascript:alert(1)',
  ])('rejects %j and falls back to /settings', (v) => {
    expect(safeEntryPoint(v)).toBe('/settings')
  })
  it('builds return and refresh paths', () => {
    expect(stripeReturnPath('/settings', 'return')).toBe('/settings?stripe=return')
    expect(stripeReturnPath('/', 'refresh')).toBe('/?stripe=refresh')
    expect(stripeReturnPath('/onboarding?step=4', 'return')).toBe('/onboarding?step=4&stripe=return')
    expect(stripeReturnPath('//evil.test', 'return')).toBe('/settings?stripe=return')
    expect(stripeReturnPath(undefined, 'refresh')).toBe('/settings?stripe=refresh')
  })
})

describe('stripeDisplay', () => {
  it('not connected (and no status yet)', () => {
    expect(stripeDisplay(st({}))).toMatchObject({ state: 'not_connected', label: 'Not connected', icon: 'i-lucide-circle-dashed', button: 'Connect Stripe', action: 'connect' })
    expect(stripeDisplay(null).state).toBe('not_connected')
  })
  it('incomplete', () => {
    expect(stripeDisplay(st({ state: 'incomplete' }))).toMatchObject({ label: 'Setup incomplete', icon: 'i-lucide-clock', button: 'Continue setup', action: 'connect' })
  })
  it('ready', () => {
    const d = stripeDisplay(st({ state: 'ready', chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true }))
    expect(d).toMatchObject({ state: 'ready', label: 'Connected', icon: 'i-lucide-circle-check', color: 'success', button: 'Open Stripe Dashboard', action: 'dashboard' })
    expect(d.copy).toContain('straight to your bank account')
  })
  it('restricted has its own copy, not the incomplete copy', () => {
    const d = stripeDisplay(st({ state: 'restricted', detailsSubmitted: true }))
    expect(d).toMatchObject({ state: 'restricted', label: 'Action needed', icon: 'i-lucide-triangle-alert', button: 'Open Stripe', action: 'dashboard' })
    expect(d.copy).toBe('Stripe has paused card payments for your account. Open Stripe to see what’s needed.')
    expect(d.copy).not.toBe(stripeDisplay(st({ state: 'incomplete' })).copy)
  })
  it('charges on, payouts off: warning, never Connected, never "straight to your bank"', () => {
    const d = stripeDisplay(st({ state: 'ready', chargesEnabled: true, payoutsEnabled: false, detailsSubmitted: true }))
    expect(d).toMatchObject({ state: 'payouts_paused', label: 'Action needed', icon: 'i-lucide-triangle-alert', button: 'Open Stripe Dashboard', action: 'dashboard' })
    expect(d.copy).toBe('Card payments are on, but Stripe has paused payouts to your bank.')
    expect(d.label).not.toBe('Connected')
    expect(d.copy).not.toContain('straight to your bank')
  })
})

describe('return message and flag', () => {
  it('connected only when ready', () => {
    expect(stripeReturnMessage(st({ state: 'ready', chargesEnabled: true, payoutsEnabled: true }))).toBe('You’re connected')
    for (const state of ['incomplete', 'restricted', 'not_connected'] as const) expect(stripeReturnMessage(st({ state }))).toBe('Setup isn’t finished yet')
    expect(stripeReturnMessage(null)).toBe('Setup isn’t finished yet')
  })
  it('the card is hidden unless the flag is on (default off)', () => {
    expect(stripeCardVisible(undefined)).toBe(false)
    expect(stripeCardVisible(false)).toBe(false)
    expect(stripeCardVisible('false')).toBe(false)
    expect(stripeCardVisible(true)).toBe(true)
    expect(stripeCardVisible('true')).toBe(true)
  })
})
