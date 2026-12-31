import { describe, expect, it } from 'vitest'
import {
  ADDRESS_DEBOUNCE_MS,
  ADDRESS_MIN_CHARS,
  AddressLookupGate,
  AddressSuggestionCache,
  addressQueryReady,
  isAbortError,
} from '../../app/utils/addressLookup'

describe('address lookup quota guards', () => {
  it('debounces and waits for a minimum number of characters', () => {
    expect(ADDRESS_DEBOUNCE_MS).toBeGreaterThanOrEqual(200)
    expect(ADDRESS_DEBOUNCE_MS).toBeLessThanOrEqual(300)
    expect(ADDRESS_MIN_CHARS).toBe(3)
    expect(addressQueryReady('12')).toBe(false)
    expect(addressQueryReady('  ab')).toBe(false)
    expect(addressQueryReady('123')).toBe(true)
    expect(addressQueryReady('123 Main')).toBe(true)
  })

  it('returns a cached query in the same session without needing the original array', () => {
    const cache = new AddressSuggestionCache()
    cache.set('org', '123 Main', [{ placeId: 'p1', text: '123 Main St' }])
    const hit = cache.get('org', '  123 MAIN ')
    expect(hit).toEqual([{ placeId: 'p1', text: '123 Main St' }])
    hit![0]!.text = 'mutated'
    expect(cache.get('org', '123 Main')?.[0]?.text).toBe('123 Main St')
    expect(cache.get('other', '123 Main')).toBeUndefined()
  })

  it('aborts the previous request when a newer one starts', () => {
    const gate = new AddressLookupGate()
    const first = gate.next()
    expect(first.signal.aborted).toBe(false)
    const second = gate.next()
    expect(first.signal.aborted).toBe(true)
    expect(second.signal.aborted).toBe(false)
    expect(gate.isCurrent(first.seq)).toBe(false)
    expect(gate.isCurrent(second.seq)).toBe(true)
    gate.cancel()
    expect(second.signal.aborted).toBe(true)
    expect(gate.isCurrent(second.seq)).toBe(false)
  })

  it('recognizes an aborted fetch so a stale cancel is not treated as Places being down', () => {
    expect(isAbortError(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(true)
    expect(isAbortError(new Error('quota'))).toBe(false)
  })
})
