import { describe, expect, it } from 'vitest'
import { paidMethodsLabel } from '../../app/utils/jobs'

describe('paidMethodsLabel', () => {
  it('lists every method once, in the order recorded', () => {
    expect(paidMethodsLabel(['cash', 'check'])).toBe('Cash + Check')
    expect(paidMethodsLabel(['check', 'cash', 'check'])).toBe('Check + Cash')
    expect(paidMethodsLabel(['cash'])).toBe('Cash')
    expect(paidMethodsLabel([])).toBe('')
  })
})
