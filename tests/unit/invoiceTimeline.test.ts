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
  expect(invoiceTimeline(invoice)).toEqual([{ at: createdAt, label: 'Invoiced', dateOnly: false }])
  const quick = invoiceTimeline(invoice, true)[0]!
  expect(quick.dateOnly).toBe(true)
  expect(invoiceEventTime(quick.at, quick.dateOnly, 'America/Chicago')).not.toMatch(/AM|PM/)
  recordInvoiceSend(invoice, 'email')
  const emailAt = invoice.lastSentAt
  expect(emailAt).toBeTruthy()
  // Simulate a legacy invoice with just the last email recorded.
  delete invoice.sends
  recordInvoiceSend(invoice, 'shared')
  invoice.status = 'paid'
  invoice.payment = { at: '2099-01-01T12:00:00Z', amount: 100, method: 'cash', by: 'tester' }
  expect(invoiceTimeline(invoice, true).slice(1)).toEqual(invoiceTimeline(invoice).slice(1))
  expect(invoiceTimeline(invoice)).toEqual([
    { at: createdAt, label: 'Invoiced', dateOnly: false },
    { at: emailAt, label: 'Sent by email' },
    { at: invoice.lastSentAt, label: 'Sent by link' },
    { at: invoice.payment.at, label: 'Payment received' },
  ])
})

it('adds a void event and keeps the original payment on the timeline', () => {
  const invoice: Invoice = {
    id: 'invoice', jobId: 'job', number: 1, createdAt: '2026-01-01T12:00:00Z', updatedAt: '2026-01-01T13:00:00Z',
    customer: { name: '', phone: '', email: '', address: '' },
    serviceAddress: '', description: '', items: [], total: 100, status: 'unpaid',
    payments: [{ id: 'p1', method: 'cash', amount: 100, at: '2026-01-01T12:30:00Z', by: 'owner', voidedAt: '2026-01-01T13:00:00Z', voidReason: 'Entered twice' }],
  }
  expect(invoiceTimeline(invoice).map((e) => e.label)).toEqual([
    'Invoiced',
    'Payment received',
    'Payment voided — Entered twice',
  ])
})

it('shows the year only for older dates and avoids a second comma', () => {
  const current = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric' }).format(new Date()))
  const stamp = (year: number) => invoiceEventTime(`${year}-01-02T15:05:00.000Z`, false, 'America/Chicago')
  expect(stamp(current)).toBe('Jan 2, 9:05 AM')
  expect(stamp(current - 1)).toBe(`Jan 2, ${current - 1} at 9:05 AM`)
})

it('records a card decline on the timeline without touching payments or status', async () => {
  const { declineReason, recordCardDecline } = await import('~/utils/invoiceTimeline')
  const createdAt = '2026-01-01T12:00:00Z'
  const invoice: Invoice = {
    id: 'invoice', jobId: 'job', number: 1, createdAt, updatedAt: createdAt,
    customer: { name: '', phone: '', email: '', address: '' },
    serviceAddress: '', description: '', items: [], total: 100, status: 'unpaid',
  }
  expect(declineReason('insufficient_funds')).toBe('insufficient funds')
  expect(declineReason()).toBe('card declined')
  expect(declineReason(null)).toBe('card declined')
  recordCardDecline(invoice, declineReason('insufficient_funds'))
  const events = invoiceTimeline(invoice)
  expect(events.at(-1)?.label).toBe('Card charge declined — insufficient funds')
  expect(invoice.status).toBe('unpaid')
  expect(invoice.payments).toBeUndefined()
})
