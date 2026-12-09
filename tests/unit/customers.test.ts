import { describe, expect, it } from 'vitest'
import { hasCustomerDetails, pickDetails } from '../../app/utils/customers'

describe('pickDetails', () => {
  it('keeps a full customer and trims the fields', () => {
    expect(pickDetails({ name: ' Jordan ', phone: ' 214 ', email: ' a@b.co ', address: ' 1 Main ' })).toEqual({
      name: 'Jordan', phone: '214', email: 'a@b.co', address: '1 Main',
    })
  })
  it('does not throw when phone, email, or address were never stored', () => {
    expect(pickDetails({ name: 'Jordan Hale' } as never)).toEqual({ name: 'Jordan Hale', phone: '', email: '', address: '' })
    expect(pickDetails(null)).toEqual({ name: '', phone: '', email: '', address: '' })
    expect(hasCustomerDetails({ name: 'Jo' } as never)).toBe(true)
    expect(hasCustomerDetails({ name: 'J' } as never)).toBe(false)
    expect(hasCustomerDetails(undefined)).toBe(false)
  })
})
