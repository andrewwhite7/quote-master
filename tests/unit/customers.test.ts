import { describe, expect, it } from 'vitest'
import type { SavedCustomer } from '../../app/utils/types'
import { customersForStorage, fillBlankDetails, findCustomer, hasCustomerDetails, isDraftCustomer, namesCompatible, pickDetails } from '../../app/utils/customers'

const saved = (id: string, name: string, extra: Partial<SavedCustomer> = {}): SavedCustomer => ({
  id, name, phone: '2145550100', email: '', address: '', notes: '', createdAt: '', ...extra,
})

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

describe('findCustomer', () => {
  it('skips a first phone match whose name belongs to someone else', () => {
    const list = [saved('c-open', 'Open Day'), saved('c-other', 'Other Day')]
    expect(findCustomer(list, { name: 'Other Day', phone: '214-555-0100', email: '', address: '' })?.id).toBe('c-other')
  })

  it('reuses a saved customer with the same name and phone', () => {
    const list = [saved('c-pat', 'Pat Homeowner', { email: 'pat@example.com', address: '1 Main St' })]
    expect(findCustomer(list, { name: 'Pat Homeowner', phone: '2145550100', email: '', address: '' })?.id).toBe('c-pat')
  })

  it('treats case, spacing, and punctuation as the same name', () => {
    expect(namesCompatible('Pat  Homeowner.', 'pat homeowner')).toBe(true)
    const list = [saved('c-pat', 'Pat Homeowner')]
    expect(findCustomer(list, { name: '  PAT   HOMEOWNER. ', phone: '2145550100', email: '', address: '' })?.id).toBe('c-pat')
  })

  it('links a first name to a full name only when the phone or email matches exactly', () => {
    const list = [saved('c-pat', 'Pat Homeowner', { email: 'pat@example.com' })]
    expect(findCustomer(list, { name: 'Pat', phone: '2145550100', email: '', address: '' })?.id).toBe('c-pat')
    expect(findCustomer(list, { name: 'Pat', phone: '', email: 'pat@example.com', address: '' })?.id).toBe('c-pat')
    expect(findCustomer(list, { name: 'Pat', phone: '', email: '', address: '1 Main St' })).toBeUndefined()
  })

  it('reuses QA566 Pat Matchson for QA566 Pat when phone and email match', () => {
    const list = [saved('c-qa566', 'QA566 Pat Matchson', {
      phone: '555-0101-566', email: 'qa566.pat@example.com',
    })]
    expect(namesCompatible('QA566 Pat Matchson', 'QA566 Pat', true)).toBe(true)
    expect(findCustomer(list, {
      name: 'QA566 Pat', phone: '555-0101-566', email: 'QA566.PAT@EXAMPLE.COM', address: '',
    })?.id).toBe('c-qa566')
    expect(findCustomer(list, {
      name: 'QA566 Pat', phone: '', email: '', address: '1 Main St',
    })).toBeUndefined()
  })

  it('never links a job to a different person who shares a phone', () => {
    const list = [saved('c-open', 'Open Day')]
    expect(findCustomer(list, { name: 'Other Day', phone: '2145550100', email: '', address: '' })).toBeUndefined()
    expect(namesCompatible('Open Day', 'Other Day', true)).toBe(false)
    expect(namesCompatible('Ann', 'Anna', true)).toBe(false)
  })

  it('fills blanks and never overwrites existing customer data', () => {
    const target = { name: 'Pat Homeowner', phone: '2145550100', email: '', address: '1 Main St' }
    expect(fillBlankDetails(target, { name: 'Someone Else', phone: '999', email: 'pat@example.com', address: '9 Other' })).toBe(true)
    expect(target).toEqual({ name: 'Pat Homeowner', phone: '2145550100', email: 'pat@example.com', address: '1 Main St' })
  })
})

describe('unsaved new customer drafts (#594)', () => {
  it('keeps a draft out of storage until Save', () => {
    const savedCustomer = saved('c-saved', 'Pat Homeowner')
    const draft = saved('c-draft', '', { address: '123 Main St, Garland, TX 75040, USA' })
    expect(customersForStorage([draft, savedCustomer], ['c-draft'])).toEqual([savedCustomer])
    expect(isDraftCustomer('c-draft', ['c-draft'])).toBe(true)
    expect(isDraftCustomer('c-saved', ['c-draft'])).toBe(false)
  })
})
