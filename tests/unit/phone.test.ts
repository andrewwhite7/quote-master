import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { callUrl, textUrl } from '../../app/utils/phone'

describe('callUrl', () => {
  it('plain 10-digit numbers get +1, and a leading + is kept', () => {
    expect(callUrl('(469) 238-1831')).toBe('tel:+14692381831')
    expect(callUrl('4692381831')).toBe('tel:+14692381831')
    expect(callUrl('+1 (469) 238-1831')).toBe('tel:+14692381831')
    expect(callUrl('1-469-238-1831')).toBe('tel:+14692381831')
    expect(callUrl('+44 20 7946 0958')).toBe('tel:+442079460958')
    expect(callUrl('555-0100')).toBe('tel:5550100')
    expect(callUrl('')).toBe('')
    expect(callUrl('call me')).toBe('')
    expect(callUrl(undefined as unknown as string)).toBe('')
  })

  it('strips every extension form from the dialed digits', () => {
    expect(callUrl('469-238-1831 x123')).toBe('tel:+14692381831,123')
    expect(callUrl('469-238-1831x123')).toBe('tel:+14692381831,123')
    expect(callUrl('469-238-1831 ext 123')).toBe('tel:+14692381831,123')
    expect(callUrl('469-238-1831 ext. 123')).toBe('tel:+14692381831,123')
    expect(callUrl('469-238-1831 ext. 45')).toBe('tel:+14692381831,45')
    expect(callUrl('469-238-1831 extension 123')).toBe('tel:+14692381831,123')
    expect(callUrl('469-238-1831 #123')).toBe('tel:+14692381831,123')
    expect(callUrl('469-238-1831 #22')).toBe('tel:+14692381831,22')
    expect(callUrl('469-238-1831;ext=7')).toBe('tel:+14692381831,7')
    expect(callUrl('469-238-1831,9')).toBe('tel:+14692381831,9')
    expect(callUrl('469,238,1831')).toBe('tel:+14692381831')
    expect(callUrl('469-238-1831ext123')).toBe('tel:+14692381831,123')
    expect(callUrl('469-238-1831 EXT 123')).toBe('tel:+14692381831,123')
    expect(callUrl('+1 (469) 238-1831 x12')).toBe('tel:+14692381831,12')
    expect(callUrl('469-238-1831x123')).not.toContain('1831123')
  })

  it('has no regex lookbehind, so Safari before 16.4 can load the module', () => {
    const src = readFileSync(new URL('../../app/utils/phone.ts', import.meta.url), 'utf8')
    expect(src.includes('(?<=')).toBe(false)
    expect(src.includes('(?<!')).toBe(false)
  })

  it('text link uses the same number and drops the extension', () => {
    expect(textUrl('469-238-1831x123')).toBe('sms:+14692381831')
    expect(textUrl('+1 469 238 1831 x12')).toBe('sms:+14692381831')
    expect(textUrl('')).toBe('')
  })
})
