import { describe, expect, it } from 'vitest'
import { isCustomerDeepLinkPath, pathFromAppOpenUrl } from '../../app/utils/deepLinks'

describe('isCustomerDeepLinkPath', () => {
  it('flags customer pay/view/share/privacy paths', () => {
    expect(isCustomerDeepLinkPath('/pay/abc')).toBe(true)
    expect(isCustomerDeepLinkPath('/view')).toBe(true)
    expect(isCustomerDeepLinkPath('/s/token')).toBe(true)
    expect(isCustomerDeepLinkPath('/c/token')).toBe(true)
    expect(isCustomerDeepLinkPath('/customers')).toBe(false)
    expect(isCustomerDeepLinkPath('/sms-privacy')).toBe(true)
    expect(isCustomerDeepLinkPath('/privacy')).toBe(true)
  })

  it('leaves staff paths alone', () => {
    expect(isCustomerDeepLinkPath('/')).toBe(false)
    expect(isCustomerDeepLinkPath('/quotes')).toBe(false)
    expect(isCustomerDeepLinkPath('/q/1')).toBe(false)
    expect(isCustomerDeepLinkPath('/login')).toBe(false)
  })
})

describe('pathFromAppOpenUrl', () => {
  it('maps the OAuth custom scheme to /confirm', () => {
    expect(pathFromAppOpenUrl('com.squatchflow.app://confirm?code=abc&next=%2F'))
      .toBe('/confirm?code=abc&next=%2F')
  })

  it('ignores other custom-scheme hosts', () => {
    expect(pathFromAppOpenUrl('com.squatchflow.app://login')).toBeNull()
    expect(pathFromAppOpenUrl('com.squatchflow.app://billing')).toBeNull()
  })

  it('maps staff https deep links', () => {
    expect(pathFromAppOpenUrl('https://app.squatchflow.com/quotes')).toBe('/quotes')
    expect(pathFromAppOpenUrl('https://dev.squatchflow.com/jobs/1')).toBe('/jobs/1')
  })

  it('ignores customer https deep links', () => {
    expect(pathFromAppOpenUrl('https://app.squatchflow.com/pay/tok')).toBeNull()
    expect(pathFromAppOpenUrl('https://app.squatchflow.com/c/tok')).toBeNull()
    expect(pathFromAppOpenUrl('https://app.squatchflow.com/view')).toBeNull()
  })

  it('ignores foreign hosts', () => {
    expect(pathFromAppOpenUrl('https://example.com/quotes')).toBeNull()
  })
})

it('opens only the HTTPS handoff path and carries no browser state into the app', () => {
  expect(pathFromAppOpenUrl('https://open.squatchflow.com/continue?from=web#hash')).toBe('/')
  expect(pathFromAppOpenUrl('https://open.squatchflow.com/login')).toBeNull()
  expect(pathFromAppOpenUrl('http://open.squatchflow.com/continue')).toBeNull()
})
