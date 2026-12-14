import type { Invoice, InvoiceSend } from './types'
import { paymentsOf } from './payments'

export function invoiceSends(invoice: Invoice): InvoiceSend[] {
  const sends = invoice.sends ?? []
  const { lastSentAt: at, lastSentVia: via } = invoice
  // Older clients stored just the latest action, including clipboard copies.
  if (at && (via === 'email' || via === 'shared') && !sends.some(s => s.at === at && s.via === via))
    return [...sends, { at, via }]
  return sends
}

export function recordInvoiceSend(invoice: Invoice, via: InvoiceSend['via']) {
  const at = new Date().toISOString()
  invoice.sends = [...invoiceSends(invoice), { at, via }]
  invoice.lastSentAt = at
  invoice.lastSentVia = via
  invoice.updatedAt = at
}

export function invoiceTimeline(invoice: Invoice) {
  const events = [{ at: invoice.createdAt, label: 'Invoiced', channel: '' }]
  for (const { at, via } of invoiceSends(invoice))
    events.push({ at, label: 'Sent', channel: via === 'email' ? 'Email' : 'Link share' })
  const payments = paymentsOf(invoice)
  payments.forEach(({ at }, index) => {
    const paid = invoice.status === 'paid' && index === payments.length - 1
    events.push({ at, label: paid ? 'Paid' : 'Payment received', channel: '' })
  })
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}
