import { describe, expect, it } from 'vitest'
import type { Customer, Invoice, Job, SavedCustomer, WarrantyRecord } from '../../app/utils/types'
import {
  JOB_CUSTOMER_REQUIRED, invoiceCustomer, jobHasCustomer, prepareJobCustomer, propagateJobCustomer,
  repairJobCustomers, requireJobCustomer, warrantyCustomer, warrantyFollowsJob, warrantyListedForCustomer,
} from '../../app/utils/jobCustomer'

const blank = (): Customer => ({ name: '', phone: '', email: '', address: '' })
const person = (name: string, extra: Partial<Customer> = {}): Customer =>
  ({ name, phone: '469-555-0100', email: `${name.split(' ')[0]!.toLowerCase()}@example.com`, address: '1 Main St', ...extra })

function job(extra: Partial<Job> = {}): Job {
  return {
    id: 'job-1', createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z',
    status: 'invoiced', customer: blank(), serviceAddress: '', description: 'Springs',
    items: [], scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
    invoiceId: 'inv-1', completedAt: '2026-12-28T01:00:00.000Z', ...extra,
  }
}

function invoice(extra: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-1', number: 1015, createdAt: '2026-12-28T01:00:00.000Z', updatedAt: '2026-12-28T01:00:00.000Z',
    status: 'paid', jobId: 'job-1', customer: blank(), serviceAddress: '', description: 'Springs',
    items: [{ id: 'li-1', name: 'Springs', qty: 1, price: 400 }], total: 400,
    payments: [{ id: 'p1', method: 'cash', amount: 400, at: '2026-12-28T02:00:00.000Z', by: 'owner-1' }],
    payment: { id: 'p1', method: 'cash', amount: 400, at: '2026-12-28T02:00:00.000Z', by: 'owner-1' },
    ...extra,
  }
}

function warranty(extra: Partial<WarrantyRecord> = {}): WarrantyRecord {
  return {
    id: 'w_job-1', source: 'job', jobId: 'job-1', customer: blank(), serviceAddress: '',
    startDate: '2026-12-28', components: [], claims: [],
    createdAt: '2026-12-28T01:00:00.000Z', updatedAt: '2026-12-28T01:00:00.000Z', ...extra,
  }
}

describe('job customer gate', () => {
  it('treats a blank job as missing a customer and a named job as ready', () => {
    expect(jobHasCustomer(job())).toBe(false)
    expect(jobHasCustomer(job({ customer: person('Pat Homeowner') }))).toBe(true)
    expect(jobHasCustomer(job({ customerId: 'c-1' }))).toBe(true)
  })

  it('refuses to finish a nameless job with a clear message', () => {
    const customers: SavedCustomer[] = []
    expect(() => requireJobCustomer(job(), customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))).toThrow(JOB_CUSTOMER_REQUIRED)
  })

  it('reuses a name-only saved customer instead of creating a duplicate', () => {
    const customers: SavedCustomer[] = [{
      id: 'c-name', notes: '', createdAt: '', name: 'QA2-561 Delete customer', phone: '', email: '', address: '',
    }]
    const j = job({
      customer: { name: 'QA2-561 Delete customer', phone: '', email: '', address: '' },
      status: 'scheduled',
      invoiceId: undefined,
    })
    const create = (d: Customer): SavedCustomer => {
      const c = { id: 'c-dup', notes: '', createdAt: '', ...d }
      customers.push(c)
      return c
    }
    expect(prepareJobCustomer(j, customers, create)).toBe(true)
    expect(j.customerId).toBe('c-name')
    expect(customers).toHaveLength(1)
    j.customerId = undefined
    expect(repairJobCustomers({ jobs: [j], invoices: [], warranties: [], customers }, create)).toBe(true)
    expect(customers).toHaveLength(1)
    expect(j.customerId).toBe('c-name')
  })

  it('links a named job to a saved customer before finishing', () => {
    const customers: SavedCustomer[] = []
    const j = job({ customer: person('Pat Homeowner'), status: 'completed' })
    requireJobCustomer(j, customers, (d) => {
      const c = { id: 'c-new', notes: '', createdAt: '2026-12-28T00:00:00.000Z', ...d }
      customers.push(c)
      return c
    })
    expect(j.customerId).toBe('c-new')
    expect(customers).toHaveLength(1)
  })
})

describe('propagating a job customer', () => {
  it('copies the attached customer onto the invoice and warranty without changing money', () => {
    const j = job({ customer: person('Pat Homeowner'), customerId: 'c-1' })
    const inv = invoice()
    const rec = warranty()
    const paid = inv.payments![0]!.amount
    expect(propagateJobCustomer({ invoices: [inv], warranties: [rec] }, j)).toBe(true)
    expect(inv.customer.name).toBe('Pat Homeowner')
    expect(inv.customer.email).toBe('pat@example.com')
    expect(inv.customerId).toBe('c-1')
    expect(inv.total).toBe(400)
    expect(inv.status).toBe('paid')
    expect(inv.payments![0]!.amount).toBe(paid)
    expect(rec.customer.name).toBe('Pat Homeowner')
    expect(rec.customerId).toBe('c-1')
  })

  it('follows a customer correction, and leaves a transferred warranty alone', () => {
    const j = job({ customer: person('New Owner'), customerId: 'c-2' })
    const rec = warranty({ customer: person('Old Owner'), customerId: 'c-1' })
    const transferred = warranty({ id: 'w_job-1', customer: person('Buyer'), customerId: 'c-buyer' })
    expect(warrantyFollowsJob(rec, j, 'c-1')).toBe(true)
    expect(warrantyFollowsJob(transferred, j, 'c-1')).toBe(false)
    propagateJobCustomer({ invoices: [invoice({ customer: person('Old Owner'), customerId: 'c-1' })], warranties: [rec] }, j, 'c-1')
    expect(rec.customerId).toBe('c-2')
    propagateJobCustomer({ invoices: [], warranties: [transferred] }, j, 'c-1')
    expect(transferred.customerId).toBe('c-buyer')
  })

  it('repairs records whose job already has the customer, and a second pass writes nothing', () => {
    const customers: SavedCustomer[] = [{ id: 'c-1', notes: '', createdAt: '', ...person('Pat Homeowner') }]
    const state = {
      jobs: [job({ customer: person('Pat Homeowner'), customerId: 'c-1' })],
      invoices: [invoice()],
      warranties: [warranty()],
      customers,
    }
    const create = (d: Customer): SavedCustomer => ({ id: 'c-x', notes: '', createdAt: '', ...d })
    expect(repairJobCustomers(state, create, {}, '2026-12-28T03:00:00.000Z')).toBe(true)
    expect(state.invoices[0]!.customer.name).toBe('Pat Homeowner')
    expect(state.warranties[0]!.customerId).toBe('c-1')
    const invoiceUpdated = state.invoices[0]!.updatedAt
    expect(repairJobCustomers(state, create, {}, '2026-12-28T04:00:00.000Z')).toBe(false)
    expect(state.invoices[0]!.updatedAt).toBe(invoiceUpdated)
  })

  it('shows the job customer when the invoice or warranty snapshot is still empty', () => {
    const j = job({ customer: person('Pat Homeowner'), customerId: 'c-1' })
    expect(invoiceCustomer(invoice(), j).name).toBe('Pat Homeowner')
    expect(warrantyCustomer(warranty(), j).email).toBe('pat@example.com')
  })

  it('keeps a transferred warranty off the original customer page', () => {
    const jobs = ['job-1']
    expect(warrantyListedForCustomer({ customerId: 'c-1', jobId: 'job-1' }, 'c-1', jobs)).toBe(true)
    expect(warrantyListedForCustomer({ jobId: 'job-1' }, 'c-1', jobs)).toBe(true)
    expect(warrantyListedForCustomer({ customerId: 'c-buyer', jobId: 'job-1' }, 'c-1', jobs)).toBe(false)
    expect(warrantyListedForCustomer({ customerId: 'c-buyer', jobId: 'job-1' }, 'c-buyer', [])).toBe(true)
  })

  it('does not create a second customer when the job still points at a deleted customer', () => {
    const customers: SavedCustomer[] = []
    const j = job({ customerId: 'c-deleted', customer: person('Pat Homeowner') })
    expect(prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))).toBe(false)
    expect(j.customerId).toBe('c-deleted')
    expect(customers).toHaveLength(0)
  })

  it('fills a job snapshot from the saved customer when only the id is present', () => {
    const customers: SavedCustomer[] = [{ id: 'c-1', notes: '', createdAt: '', ...person('Pat Homeowner') }]
    const j = job({ customerId: 'c-1' })
    expect(prepareJobCustomer(j, customers, (d) => ({ id: 'c-x', notes: '', createdAt: '', ...d }))).toBe(true)
    expect(j.customer.name).toBe('Pat Homeowner')
  })

  it('does not rename a job just because another job shares its phone', () => {
    const customers: SavedCustomer[] = []
    const create = (d: Customer): SavedCustomer => {
      const c = { id: `c-${customers.length + 1}`, notes: '', createdAt: '', ...d }
      customers.push(c)
      return c
    }
    const open = job({ id: 'open', customer: { name: 'Open Day', phone: '2145550100', email: '', address: '' } })
    const other = job({ id: 'other', customer: { name: 'Other Day', phone: '2145550100', email: '', address: '' } })
    expect(prepareJobCustomer(open, customers, create)).toBe(true)
    expect(prepareJobCustomer(other, customers, create)).toBe(true)
    expect(open.customer.name).toBe('Open Day')
    expect(other.customer.name).toBe('Other Day')
    expect(other.customerId).not.toBe(open.customerId)
    expect(customers.map((c) => c.name)).toEqual(['Open Day', 'Other Day'])
  })

  it('reuses QA566 Pat Matchson when the job is QA566 Pat with the same phone and uppercased email', () => {
    const customers: SavedCustomer[] = [{
      id: 'c-qa566', notes: '', createdAt: '', name: 'QA566 Pat Matchson',
      phone: '555-0101-566', email: 'qa566.pat@example.com', address: '',
    }]
    const j = job({
      customer: { name: 'QA566 Pat', phone: '555-0101-566', email: 'QA566.PAT@EXAMPLE.COM', address: '' },
      status: 'scheduled',
    })
    expect(prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))).toBe(true)
    expect(j.customerId).toBe('c-qa566')
    expect(customers).toHaveLength(1)
    expect(customers[0]!.name).toBe('QA566 Pat Matchson')
    expect(customers[0]!.email).toBe('qa566.pat@example.com')
  })

  it('reuses an existing saved customer with the same name and phone', () => {
    const customers: SavedCustomer[] = [{ id: 'c-pat', notes: '', createdAt: '', ...person('Pat Homeowner') }]
    const j = job({ customer: person('Pat Homeowner'), status: 'scheduled' })
    expect(prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))).toBe(true)
    expect(j.customerId).toBe('c-pat')
    expect(customers).toHaveLength(1)
    expect(j.customer.name).toBe('Pat Homeowner')
  })

  it('links the later same-name phone match instead of creating a duplicate', () => {
    const customers: SavedCustomer[] = [
      { id: 'c-open', notes: '', createdAt: '', name: 'Open Day', phone: '2145550100', email: '', address: '' },
      { id: 'c-other', notes: '', createdAt: '', name: 'Other Day', phone: '2145550100', email: '', address: '' },
    ]
    const j = job({ customer: { name: 'Other Day', phone: '2145550100', email: '', address: '' } })
    prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))
    expect(j.customerId).toBe('c-other')
    expect(customers).toHaveLength(2)
  })

  it('copies a missing email and address from the saved customer onto the job, and fills customer blanks', () => {
    const customers: SavedCustomer[] = [{
      id: 'c-pat', notes: '', createdAt: '', name: 'Pat Homeowner', phone: '469-555-0100', email: 'pat@example.com', address: '1 Main St',
    }]
    const j = job({ customer: { name: 'Pat Homeowner', phone: '469-555-0100', email: '', address: '' } })
    expect(prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))).toBe(true)
    expect(j.customer.email).toBe('pat@example.com')
    expect(j.customer.address).toBe('1 Main St')
    expect(j.serviceAddress).toBe('1 Main St')

    const sparse: SavedCustomer[] = [{
      id: 'c-2', notes: '', createdAt: '', name: 'Riley Homeowner', phone: '469-555-0199', email: '', address: '',
    }]
    const withEmail = job({
      id: 'job-2',
      customer: { name: 'Riley Homeowner', phone: '469-555-0199', email: 'riley@example.com', address: '2 Oak St' },
    })
    prepareJobCustomer(withEmail, sparse, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))
    expect(sparse[0]!.email).toBe('riley@example.com')
    expect(sparse[0]!.address).toBe('2 Oak St')
    expect(sparse[0]!.name).toBe('Riley Homeowner')
  })

  it('does not overwrite a saved customer email or address that is already filled', () => {
    const customers: SavedCustomer[] = [{
      id: 'c-pat', notes: '', createdAt: '', name: 'Pat Homeowner', phone: '469-555-0100', email: 'keep@example.com', address: '1 Main St',
    }]
    const j = job({ customer: { name: 'Pat Homeowner', phone: '469-555-0100', email: 'new@example.com', address: '9 Other St' } })
    prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))
    expect(customers[0]!.email).toBe('keep@example.com')
    expect(customers[0]!.address).toBe('1 Main St')
    expect(j.customer.email).toBe('new@example.com')
    expect(j.customer.address).toBe('9 Other St')
  })

  it('a second prepare pass writes nothing after blanks are filled', () => {
    const customers: SavedCustomer[] = [{
      id: 'c-pat', notes: '', createdAt: '', name: 'Pat Homeowner', phone: '469-555-0100', email: 'pat@example.com', address: '1 Main St',
    }]
    const j = job({ customer: { name: 'Pat Homeowner', phone: '469-555-0100', email: '', address: '' } })
    expect(prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))).toBe(true)
    expect(prepareJobCustomer(j, customers, (d) => ({ id: 'c-new', notes: '', createdAt: '', ...d }))).toBe(false)
  })
})
