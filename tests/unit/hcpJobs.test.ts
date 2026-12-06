import { describe, expect, it } from 'vitest'
import { parseHcpCustomers } from '../../app/utils/hcpImport/customers'
import { parseHcpJobs } from '../../app/utils/hcpImport/jobs'

describe('parseHcpJobs', () => {
  it('uses the same customer keys as the customer export', () => {
    const customer = parseHcpCustomers('ID,First Name,Last Name\nFAKE-C1,Fake,Customer').customers[0]!
    const job = parseHcpJobs('Invoice,Customer ID,First Name,Last Name\nFAKE-1,FAKE-C1,Fake,Customer').jobs[0]!
    expect(job.customer).toEqual({ externalId: customer.externalId, name: customer.name })
  })

  it('reads historical invoice data, CSV quoting and Chicago dates', () => {
    const csv = '\uFEFFInvoice,HCP ID,Customer ID,Customer,Job Status,Date,Employee,Job Tags,Description,Line Items,Materials,Tax,Discount,Amount,Paid Amount,Due,Payment History\r\n' +
      'FAKE-1,J-1,C-1,"Fake, Customer",Done,07/04/2026 2:30 PM,"Fake Tech; Fake Helper","fake; sample","A ""fake"" job","Fake service: $1,200.20\nFake part: $0.30",$10.00,$2.00,$1.00,"$1,211.50",$200.05,"$1,011.45","Fake payment"\r\n'
    const { jobs, warnings } = parseHcpJobs(csv)
    expect(warnings.map(w => w.code)).toEqual(['unparsed-payments'])
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      row: 2, imported: true, externalId: 'J-1',
      customer: { externalId: 'C-1', name: 'Fake, Customer' },
      status: 'Done', scheduledAt: '2026-07-04T19:30:00.000Z',
      employees: ['Fake Tech', 'Fake Helper'], tags: ['fake', 'sample'], description: 'A "fake" job',
      invoice: {
        imported: true, number: 'FAKE-1', materialsCents: 1000, taxCents: 200, discountCents: 100,
        totalCents: 121150, paidCents: 20005, dueCents: 101145, paymentHistoryRaw: 'Fake payment',
        lineItems: [{ name: 'Fake service', amountCents: 120020 }, { name: 'Fake part', amountCents: 30 }],
      },
    })
  })

  it('warns for mismatched totals and retains unrecognized line and payment data', () => {
    const { jobs, warnings } = parseHcpJobs('Invoice,Customer,Line Items,Tax,Amount,Payment History\n1,Fake One,Fake item: $1.00,$0.10,$1.20,Fake payment\n2,Fake Two,unstructured item,,$5.00,unstructured history')
    expect(warnings.map(w => [w.row, w.code])).toEqual([[2, 'unparsed-payments'], [2, 'total-mismatch'], [3, 'unparsed-line-items'], [3, 'unparsed-payments']])
    expect(jobs[1]!.invoice).toMatchObject({ lineItems: [], lineItemsRaw: 'unstructured item', paymentHistoryRaw: 'unstructured history' })
  })

  it('rejects invalid and unsafe money without inventing zero values', () => {
    const { jobs, warnings } = parseHcpJobs('Invoice,Amount,Paid Amount,Due,Discount\n1,"$1,23",1.234,90071992547409.92,($2.10)\n2,0.30,0.10,0.20,-$1.00')
    expect(jobs[0]!.invoice).toMatchObject({ totalCents: null, paidCents: null, dueCents: null, discountCents: -210 })
    expect(jobs[1]!.invoice).toMatchObject({ totalCents: 30, paidCents: 10, dueCents: 20, discountCents: -100 })
    expect(warnings.filter(w => w.code === 'invalid-money')).toHaveLength(3)
  })

  it('handles daylight saving time, invalid dates and missing optional fields', () => {
    const { jobs, warnings } = parseHcpJobs('Invoice,First Name,Last Name,Scheduled Date\n1,Fake,Winter,2026-01-15 08:00\n2,Fake,Spring,03/08/2026 2:30 AM\n3,Fake,Fall,11/01/2026 1:30 AM\n4,Fake,Invalid,02/30/2026\n5,Fake,Date,2026-07-01')
    expect(jobs.map(j => j.scheduledAt)).toEqual(['2026-01-15T14:00:00.000Z', null, null, null, '2026-07-01T05:00:00.000Z'])
    expect(jobs[0]!.customer).toEqual({ externalId: '', name: 'Fake Winter' })
    expect(warnings.map(w => w.code)).toEqual(['invalid-date', 'invalid-date', 'invalid-date'])
  })

  it('refuses malformed CSV and unknown headers', () => {
    expect(parseHcpJobs('')).toEqual({ jobs: [], warnings: [] })
    expect(parseHcpJobs('Invoice,Customer\n1,"unterminated').warnings[0]!.code).toBe('invalid-csv')
    expect(parseHcpJobs('Unknown\nvalue').warnings[0]!.code).toBe('invalid-header')
  })
})
