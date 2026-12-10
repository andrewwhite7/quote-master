import { describe, expect, it } from 'vitest'
import { homeLabel } from '../../app/utils/homeLabel'

describe('homeLabel', () => {
  it('is My Day only for a tech', () => {
    expect(homeLabel('tech')).toBe('My Day')
  })

  it('is Today for an owner, an admin, and nobody', () => {
    expect(homeLabel('owner')).toBe('Today')
    expect(homeLabel('admin')).toBe('Today')
    expect(homeLabel(null)).toBe('Today')
    expect(homeLabel(undefined)).toBe('Today')
  })
})
