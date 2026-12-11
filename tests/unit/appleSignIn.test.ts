import { describe, expect, it } from 'vitest'
import { appleFullName, isAppleCancel, isAppleRelayEmail, makeAppleNonce, sha256Hex } from '../../app/utils/appleSignIn'

describe('sha256Hex', () => {
  it('matches the known SHA-256 of "abc"', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('makeAppleNonce', () => {
  it('returns a raw nonce and its SHA-256 hex, fresh each time', async () => {
    const a = await makeAppleNonce()
    const b = await makeAppleNonce()
    expect(a.raw).toMatch(/^[0-9a-f]{64}$/)
    expect(a.hashed).toBe(await sha256Hex(a.raw))
    expect(a.hashed).not.toBe(a.raw)
    expect(a.raw).not.toBe(b.raw)
  })
})

describe('appleFullName', () => {
  it('joins given and family name', () => {
    expect(appleFullName({ givenName: 'Sam', familyName: 'Rivera' })).toBe('Sam Rivera')
    expect(appleFullName({ givenName: 'Sam', familyName: null })).toBe('Sam')
  })
  it('is null when Apple sends no name (later sign-ins)', () => {
    expect(appleFullName({ givenName: null, familyName: null })).toBeNull()
    expect(appleFullName({ givenName: ' ', familyName: '' })).toBeNull()
    expect(appleFullName(undefined)).toBeNull()
  })
})

describe('isAppleRelayEmail', () => {
  it('recognises Hide My Email relay addresses', () => {
    expect(isAppleRelayEmail('abc123@privaterelay.appleid.com')).toBe(true)
    expect(isAppleRelayEmail('ABC@PrivateRelay.AppleID.com')).toBe(true)
  })
  it('does not flag normal addresses', () => {
    expect(isAppleRelayEmail('pat@example.com')).toBe(false)
    expect(isAppleRelayEmail('x@privaterelay.appleid.com.evil.test')).toBe(false)
    expect(isAppleRelayEmail(null)).toBe(false)
  })
})

describe('isAppleCancel', () => {
  it('treats a cancelled sheet as a cancel', () => {
    expect(isAppleCancel(new Error('The user canceled the authorization attempt'))).toBe(true)
    expect(isAppleCancel({ message: 'Error 1001', code: 'x' })).toBe(true)
  })
  it('does not swallow real failures', () => {
    expect(isAppleCancel(new Error('Network request failed'))).toBe(false)
  })
})
