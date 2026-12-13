import { describe, expect, it } from 'vitest'
import { afterSignInRoute, onboardingGuard, safeNext } from '../../app/utils/onboardingRoute'

describe('afterSignInRoute', () => {
  it('sends someone with no team to /onboarding', () => {
    expect(afterSignInRoute(null)).toBe('/onboarding')
    expect(afterSignInRoute(null, '/quotes')).toBe('/onboarding')
  })
  it('sends a member to Today or their next page', () => {
    expect(afterSignInRoute({ role: 'tech' })).toBe('/')
    expect(afterSignInRoute({ role: 'owner' }, '/quotes')).toBe('/quotes')
  })
  it('refuses off-site and wizard return addresses', () => {
    expect(safeNext('//evil.com')).toBe('/')
    expect(safeNext('https://evil.com')).toBe('/')
    expect(safeNext('/onboarding')).toBe('/')
  })
})

describe('onboardingGuard', () => {
  it('needs a Supabase session', () => expect(onboardingGuard(false, null)).toBe('/signup'))
  it('lets a signed-in person without a team in', () => expect(onboardingGuard(true, null)).toBeNull())
  it('lets the owner resume an unfinished wizard', () => expect(onboardingGuard(true, { role: 'owner', wizardUnfinished: true })).toBeNull())
  it('sends a finished owner, admins and techs to Today', () => {
    expect(onboardingGuard(true, { role: 'owner' })).toBe('/')
    expect(onboardingGuard(true, { role: 'admin', wizardUnfinished: true })).toBe('/')
    expect(onboardingGuard(true, { role: 'tech' })).toBe('/')
  })
})
