import type { Invoice, InvoiceSend } from './types'
import { paymentsOf } from './payments'

export const SENT_VIA = { email: { label: 'Sent by email', icon: 'i-lucide-mail-check' }, shared: { label: 'Sent by link', icon: 'i-lucide-share-2' } } as const

export function invoiceEventTime(iso: string, dateOnly = false) {
  const date = new Date(iso)
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year })
  if (dateOnly) return day
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return day + (year ? ' at ' : ', ') + time
}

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

export function invoiceTimeline(invoice: Invoice, quickBill = false) {
  // Quick bill collects a completion day only. Sends and payments have real timestamps.
  const events: { at: string, label: string, dateOnly?: boolean }[] = [
    { at: invoice.createdAt, label: 'Invoiced', dateOnly: quickBill },
  ]
  for (const { at, via } of invoiceSends(invoice))
    events.push({ at, label: SENT_VIA[via].label })
  for (const { at } of paymentsOf(invoice))
    events.push({ at, label: 'Payment received' })
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}
