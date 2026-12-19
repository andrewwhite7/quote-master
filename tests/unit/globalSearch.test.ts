import { describe, expect, it } from 'vitest'
import type { Invoice, Job, Quote, SavedCustomer } from '../../app/utils/types'
import { customerForAction, flattenHits, isTypingTarget, rememberCustomerHit, searchCompany, type SearchSource } from '../../app/utils/globalSearch'

const customer = (o: Partial<SavedCustomer> & { id: string }): SavedCustomer => ({
  name: 'Jordan Hale',
  phone: '555-0100',
  email: 'jordan@example.test',
  address: '12 Pine St',
  notes: '',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...o,
})

const quote = (o: Partial<Quote> & { id: string, number: number }): Quote => ({
  status: 'sent',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  customer: { name: 'Jordan Hale', phone: '', email: '', address: '' },
  customerId: 'c1',
  title: 'Spring replacement',
  note: '',
  options: [],
  addOns: [],
  showItems: false,
  ...o,
})

const job = (o: Partial<Job> & { id: string }): Job => ({
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedAt: '2026-12-03T00:00:00.000Z',
  status: 'scheduled',
  customer: { name: 'Jordan Hale', phone: '', email: '', address: '' },
  customerId: 'c1',
  serviceAddress: '12 Pine St',
  description: 'Replace two springs',
  items: [],
  scheduledDate: '2026-12-10',
  arrivalWindow: '8–10 AM',
  assigneeId: '',
  assigneeName: '',
  quoteId: 'q1',
  ...o,
})

const invoice = (o: Partial<Invoice> & { id: string, number: number }): Invoice => ({
  createdAt: '2026-12-04T00:00:00.000Z',
  updatedAt: '2026-12-04T00:00:00.000Z',
  status: 'unpaid',
  jobId: 'j1',
  customer: { name: 'Jordan Hale', phone: '', email: '', address: '' },
  customerId: 'c1',
  serviceAddress: '12 Pine St',
  description: 'Spring job',
  items: [],
  total: 1250,
  ...o,
})

const source = (o: Partial<SearchSource> = {}): SearchSource => ({
  customers: [customer({ id: 'c1' }), customer({ id: 'c2', name: 'Sam Ortiz', phone: '555-0199', email: 'sam@example.test', address: '9 Oak Ave' })],
  quotes: [quote({ id: 'q1', number: 1042 }), quote({ id: 'q2', number: 1043, status: 'draft', title: 'Opener install', customer: { name: 'Sam Ortiz', phone: '', email: '', address: '' }, customerId: 'c2' })],
  jobs: [job({ id: 'job-aaa' }), job({ id: 'job-bbb', customer: { name: 'Sam Ortiz', phone: '', email: '', address: '' }, customerId: 'c2', description: 'Opener tune-up', quoteId: 'q2', status: 'in_progress' })],
  invoices: [invoice({ id: 'i1', number: 88 }), invoice({ id: 'i2', number: 89, status: 'paid', total: 400, customer: { name: 'Sam Ortiz', phone: '', email: '', address: '' }, customerId: 'c2' })],
  revenue: true,
  ...o,
})

describe('searchCompany matching', () => {
  it('finds a customer by name, phone digits, email and address', () => {
    const data = source()
    expect(flattenHits(searchCompany(data, 'hale')).some((h) => h.id === 'customer-c1')).toBe(true)
    expect(flattenHits(searchCompany(data, '5550100')).some((h) => h.id === 'customer-c1')).toBe(true)
    expect(flattenHits(searchCompany(data, 'jordan@example')).some((h) => h.id === 'customer-c1')).toBe(true)
    expect(flattenHits(searchCompany(data, 'pine')).some((h) => h.id === 'customer-c1')).toBe(true)
    expect(searchCompany(data, 'nobody').some((g) => g.id === 'customer')).toBe(false)
    expect(flattenHits(searchCompany(data, 'nobody')).some((h) => h.kind !== 'action')).toBe(false)
  })

  it('finds a quote by number, customer, title and status', () => {
    const data = source()
    expect(flattenHits(searchCompany(data, '1042')).some((h) => h.to === '/q/q1')).toBe(true)
    expect(flattenHits(searchCompany(data, '#1042')).some((h) => h.to === '/q/q1')).toBe(true)
    expect(flattenHits(searchCompany(data, 'spring replacement')).some((h) => h.to === '/q/q1')).toBe(true)
    expect(flattenHits(searchCompany(data, 'draft')).some((h) => h.to === '/q/q2')).toBe(true)
  })

  it('finds a job by id, linked quote number, customer, notes and status', () => {
    const data = source()
    expect(flattenHits(searchCompany(data, 'job-aaa')).some((h) => h.to === '/jobs/job-aaa')).toBe(true)
    expect(flattenHits(searchCompany(data, '1042')).some((h) => h.to === '/jobs/job-aaa')).toBe(true)
    expect(flattenHits(searchCompany(data, 'two springs')).some((h) => h.to === '/jobs/job-aaa')).toBe(true)
    expect(flattenHits(searchCompany(data, 'in progress')).some((h) => h.to === '/jobs/job-bbb')).toBe(true)
  })

  it('finds an invoice by number, customer, status and total for office roles', () => {
    const data = source()
    expect(flattenHits(searchCompany(data, 'INV-88')).some((h) => h.to === '/invoices/i1')).toBe(true)
    expect(flattenHits(searchCompany(data, '88')).some((h) => h.to === '/invoices/i1')).toBe(true)
    expect(flattenHits(searchCompany(data, 'unpaid')).some((h) => h.to === '/invoices/i1')).toBe(true)
    expect(flattenHits(searchCompany(data, '1250')).some((h) => h.to === '/invoices/i1')).toBe(true)
    expect(flattenHits(searchCompany(data, '$1,250')).some((h) => h.to === '/invoices/i1')).toBe(true)
  })

  it('hides invoices from techs and never searches invoice totals for them', () => {
    const hits = flattenHits(searchCompany(source({ revenue: false }), '1250'))
    expect(hits.some((h) => h.kind === 'invoice')).toBe(false)
    expect(searchCompany(source({ revenue: false }), 'INV-88').some((g) => g.id === 'invoice')).toBe(false)
  })
})

describe('searchCompany grouping and actions', () => {
  it('groups matches as Customers, Quotes, Jobs, Invoices', () => {
    const groups = searchCompany(source(), 'jordan')
    expect(groups.map((g) => g.label)).toEqual(['Customers', 'Quotes', 'Jobs', 'Invoices', 'Actions'])
    expect(groups.find((g) => g.id === 'customer')?.hits[0]?.to).toBe('/customers/c1')
  })

  it('offers New quote on an empty query and New quote for a matching customer', () => {
    const empty = searchCompany(source(), '')
    expect(empty).toHaveLength(1)
    expect(empty[0]?.hits.map((h) => h.title)).toEqual(['New quote', 'New job'])

    const groups = searchCompany(source(), 'hale')
    const actions = groups.find((g) => g.id === 'actions')?.hits ?? []
    expect(actions.some((h) => h.title === 'New quote for Jordan Hale' && h.to === '/customers/c1?new=1')).toBe(true)
  })

  it('uses the highlighted customer for New quote for, even when another customer also matches', () => {
    const data = source({
      customers: [
        customer({ id: 'c1', name: 'Jordan Hale' }),
        customer({ id: 'c3', name: 'Jordan Blake', phone: '555-0111', email: 'blake@example.test', address: '3 Elm' }),
      ],
    })
    const first = searchCompany(data, 'jordan')
    const highlighted = first.find((g) => g.id === 'customer')?.hits.find((h) => h.customerId === 'c3')
    expect(customerForAction(first, highlighted)?.id).toBe('c3')
    const next = searchCompany(data, 'jordan', highlighted)
    expect(next.find((g) => g.id === 'actions')?.hits.some((h) => h.to === '/customers/c3?new=1')).toBe(true)

    const action = next.find((g) => g.id === 'actions')?.hits.find((h) => h.id === 'action-quote-for-c3')
    const kept = rememberCustomerHit(highlighted ?? null, action)
    expect(kept).toEqual({ id: 'c3', title: 'Jordan Blake' })
    expect(rememberCustomerHit(kept, action)).toBe(kept)
    expect(searchCompany(data, 'jordan', kept).find((g) => g.id === 'actions')?.hits.some((h) => h.to === '/customers/c3?new=1')).toBe(true)
  })

  it('ranks a prefix match above a later substring', () => {
    const data = source({
      customers: [
        customer({ id: 'late', name: 'Pat Hale' }),
        customer({ id: 'early', name: 'Hale Cabin' }),
      ],
    })
    const names = searchCompany(data, 'hale').find((g) => g.id === 'customer')?.hits.map((h) => h.title)
    expect(names?.[0]).toBe('Hale Cabin')
  })
})

describe('isTypingTarget', () => {
  it('treats inputs, textareas and contenteditable as typing, and a button as not', () => {
    expect(isTypingTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
  })
})
