import { describe, expect, it } from 'vitest'
import { pageKeyFor } from '../../app/utils/pageKey'

describe('pageKeyFor', () => {
  it('gives each quote URL its own key (Duplicate quote must not reuse the previous quote page)', () => {
    expect(pageKeyFor(1, { path: '/q/A' })).not.toBe(pageKeyFor(1, { path: '/q/B' }))
  })
  it('changes when the store is swapped, so open pages re-mount', () => {
    expect(pageKeyFor(1, { path: '/q/A' })).not.toBe(pageKeyFor(2, { path: '/q/A' }))
  })
  it('is stable for the same store and route', () => {
    expect(pageKeyFor(3, { path: '/jobs/x' })).toBe(pageKeyFor(3, { path: '/jobs/x' }))
  })
})
