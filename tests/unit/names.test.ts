import { describe, expect, it } from 'vitest'
import { CUSTOMER_NAME_HINT_AT, CUSTOMER_NAME_MAX, clampCustomerName } from '../../shared/utils/names'
import { seedSettings } from '../../app/utils/seed'

describe('customer names', () => {
  it('stops at 120 characters and trims surrounding space first', () => {
    expect(CUSTOMER_NAME_MAX).toBe(120)
    expect(CUSTOMER_NAME_HINT_AT).toBe(100)
    expect(clampCustomerName(`  ${'A'.repeat(200)}  `)).toBe('A'.repeat(120))
    expect(clampCustomerName('  Ada Lovelace  ')).toBe('Ada Lovelace')
    expect(clampCustomerName('')).toBe('')
  })
})

describe('quote and invoice numbers', () => {
  it('start at 1001, so the first saved number is already in the customer-facing range', () => {
    const settings = seedSettings()
    expect(settings.nextNumber).toBe(1001)
    expect(settings.nextInvoiceNumber).toBe(1001)
    const quoteNumber = settings.nextNumber++
    const invoiceNumber = settings.nextInvoiceNumber++
    expect(quoteNumber).toBe(1001)
    expect(invoiceNumber).toBe(1001)
    expect(settings.nextNumber).toBe(1002)
    expect(settings.nextInvoiceNumber).toBe(1002)
  })
})
