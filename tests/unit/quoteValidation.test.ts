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
