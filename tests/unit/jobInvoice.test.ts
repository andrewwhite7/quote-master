import { describe, expect, it } from 'vitest'
import { JOB_LINE_ITEMS_REQUIRED, invoiceHasLineItems, jobHasLineItems } from '../../app/utils/jobInvoice'
import { statusOf } from '../../app/utils/payments'

describe('jobHasLineItems', () => {
  it('rejects a missing, empty, or unnamed item list', () => {
    expect(jobHasLineItems(undefined)).toBe(false)
    expect(jobHasLineItems({ items: [] })).toBe(false)
    expect(jobHasLineItems({ items: [{ id: 'i', name: '  ', qty: 1, price: 0 }] })).toBe(false)
  })

  it('accepts a named line, including an explicit $0 warranty or free-work line', () => {
    expect(jobHasLineItems({ items: [{ id: 'i', name: 'Warranty spring', qty: 1, price: 0 }] })).toBe(true)
    expect(jobHasLineItems({ items: [{ id: 'i', name: 'Service call', qty: 1, price: 89 }] })).toBe(true)
  })

  it('uses the same rule for invoice rows', () => {
    expect(invoiceHasLineItems({ items: [] })).toBe(false)
    expect(invoiceHasLineItems({ items: [{ name: 'Free callback' }] })).toBe(true)
  })

  it('keeps the user-facing message specific', () => {
    expect(JOB_LINE_ITEMS_REQUIRED).toMatch(/line item/)
    expect(JOB_LINE_ITEMS_REQUIRED).toMatch(/\$0/)
  })
})

describe('existing $0 invoices', () => {
  it('still labels a $0 invoice with nothing due as paid so old records keep syncing', () => {
    expect(statusOf({ total: 0, payments: [] })).toBe('paid')
  })
})
