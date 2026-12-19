import { optionPrice, snapshotProblem } from '../../server/utils/links'
import { describe, expect, it } from 'vitest'
import type { QuoteOption } from '../../app/utils/types'
import { quoteContentProblem } from '../../app/utils/quoteValidation'

const option = (overrides: Partial<QuoteOption> = {}): QuoteOption => ({
  id: 'o1', tier: 'Good', name: 'Repair', features: [],
  items: [{ id: 'i1', name: 'Diagnostic', qty: 1, price: 0 }],
  ...overrides,
})

describe('quoteContentProblem', () => {
  it('allows a named zero-dollar line item', () => {
    expect(quoteContentProblem({ options: [option()] })).toBeNull()
  })

  it('requires an option and real work content', () => {
    expect(quoteContentProblem({ options: [] })).toMatch(/at least one option/i)
    expect(quoteContentProblem({ options: [option({ name: '' })] })).toMatch(/name/i)
    expect(quoteContentProblem({ options: [option({ items: [] })] })).toMatch(/line item/i)
    expect(quoteContentProblem({ options: [option({ items: [{ id: 'i1', name: '', qty: 1, price: 0 }] })] })).toMatch(/name every line item/i)
  })

  it('treats missing options as a problem instead of throwing', () => {
    expect(quoteContentProblem(undefined)).toMatch(/option/i)
    expect(quoteContentProblem({ options: undefined })).toMatch(/option/i)
    expect(quoteContentProblem({ options: [option({ features: undefined as unknown as string[] })] })).toBeNull()
  })

  it('blocks invalid quantities and negative prices', () => {
    expect(quoteContentProblem({ options: [option({ items: [{ id: 'i1', name: 'Work', qty: 0, price: 10 }] })] })).toMatch(/quantity/i)
    expect(quoteContentProblem({ options: [option({ items: [{ id: 'i1', name: 'Work', qty: 1, price: -100 }] })] })).toMatch(/negative/i)
  })
})

it.each([
  ['amount', -1], ['amount', 20.01], ['amount', 0.001], ['percent', 101], ['percent', NaN],
] as const)('rejects invalid %s discounts of %s before sending or approving', (type, value) => {
  const o = option({ items: [{ id: 'i', name: 'Rollers', qty: 2, price: 10, discount: { type, value } }] })
  expect(quoteContentProblem({ options: [o] })).toBeTruthy()
  expect(snapshotProblem({ n: 1, o: [o], a: [] })).toBeTruthy()
})

it('rounds the percentage savings once across all units', () => {
  const o = option({ items: [{ id: 'i', name: 'Rollers', qty: 3, price: 10.05, discount: { type: 'percent', value: 10 } }] })
  expect(quoteContentProblem({ options: [o] })).toBeNull()
  expect(optionPrice(o)).toBe(27.13)
})
