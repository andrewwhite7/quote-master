import { expect, it } from 'vitest'
import type { Invoice } from '~/utils/types'
import { invoiceEventTime, invoiceTimeline, recordInvoiceSend } from '~/utils/invoiceTimeline'

it('ignores old clipboard actions and retains distinct email, share and payment events', () => {
  const createdAt = '2026-01-01T12:00:00Z'
  const invoice: Invoice = {
    id: 'invoice', jobId: 'job', number: 1, createdAt, updatedAt: createdAt,
    customer: { name: '', phone: '', email: '', address: '' },
    serviceAddress: '', description: '', items: [], total: 100, status: 'unpaid',
    lastSentAt: createdAt, lastSentVia: 'copied',
  }
  expect(invoiceTimeline(invoice)).toEqual([{ at: createdAt, label: 'Invoiced' }])
  recordInvoiceSend(invoice, 'email')
  const emailAt = invoice.lastSentAt
  expect(emailAt).toBeTruthy()
  // Simulate a legacy invoice with just the last email recorded.
  delete invoice.sends
  recordInvoiceSend(invoice, 'shared')
  invoice.status = 'paid'
  invoice.payment = { at: '2099-01-01T12:00:00Z', amount: 100, method: 'cash', by: 'tester' }
  expect(invoiceTimeline(invoice)).toEqual([
    { at: createdAt, label: 'Invoiced' },
    { at: emailAt, label: 'Sent by email' },
    { at: invoice.lastSentAt, label: 'Sent by link' },
    { at: invoice.payment.at, label: 'Payment received' },
  ])
})

it('shows the year only for older dates and avoids a second comma', () => {
  const current = new Date().getFullYear()
  const stamp = (year: number) => invoiceEventTime(new Date(year, 0, 2, 9, 5).toISOString())
  expect(stamp(current)).toBe('Jan 2, 9:05 AM')
  expect(stamp(current - 1)).toBe(`Jan 2, ${current - 1} at 9:05 AM`)
})
