import { expect, it } from 'vitest'
import { takePayment } from '../../app/utils/sync'
import { paidTotal, paymentsOf, statusOf } from '../../app/utils/payments'
import type { Invoice, Payment } from '../../app/utils/types'

const pay = (id: string, amount: number, extra: Partial<Payment> = {}): Payment => ({
  id, method: 'cash', amount, at: `2026-12-28T1${id.slice(-1)}:00:00.000Z`, by: 'tech', ...extra,
})

const invoice = (payments: Payment[], extra: Partial<Invoice> = {}): Invoice => ({
  id: 'inv-1', number: 1102, createdAt: '2026-12-28T16:00:00.000Z', updatedAt: '2026-12-28T18:00:00.000Z',
  status: 'partial', jobId: 'job-1', customer: { name: 'Pat', phone: '', email: '', address: '' },
  serviceAddress: '', description: '', items: [], total: 100, payments, ...extra,
})

it('marks a local payment voided when the office voided it, and drops it from the paid total', () => {
  const local = invoice([pay('p1', 40)])
  const server = invoice([{ ...pay('p1', 40), voidedAt: '2026-12-28T19:00:00.000Z', voidReason: 'Entered twice', voidedBy: 'owner' }], {
    status: 'unpaid', updatedAt: '2026-12-28T19:00:00.000Z',
  })
  takePayment(local, server, invoice([pay('p1', 40)]))
  expect(paymentsOf(local)[0]).toMatchObject({ id: 'p1', voidReason: 'Entered twice' })
  expect(paidTotal(local)).toBe(0)
  expect(statusOf(local)).toBe('unpaid')
})

it('keeps a concurrent new tech payment when the office voids a different payment', () => {
  const office = pay('office', 30, { by: 'owner', at: '2026-12-28T18:00:00.000Z' })
  const tech = pay('tech', 20, { at: '2026-12-28T18:05:00.000Z' })
  const local = invoice([office, tech])
  const server = invoice([
    { ...office, voidedAt: '2026-12-28T19:00:00.000Z', voidReason: 'Wrong amount', voidedBy: 'owner' },
    tech,
  ], { status: 'partial', updatedAt: '2026-12-28T19:00:00.000Z' })
  takePayment(local, server, invoice([office]))
  expect(paymentsOf(local).map((p) => p.id).sort()).toEqual(['office', 'tech'])
  expect(paymentsOf(local).find((p) => p.id === 'office')?.voidedAt).toBeTruthy()
  expect(paidTotal(local)).toBe(20)
  expect(statusOf(local)).toBe('partial')
})

it('does not revive a voided payment from a stale office tab merge', () => {
  const voided = { ...pay('p1', 50), voidedAt: '2026-12-28T19:00:00.000Z', voidReason: 'Entered twice', voidedBy: 'owner' }
  const local = invoice([pay('p1', 50)], { status: 'partial' })
  const server = invoice([voided], { status: 'unpaid', updatedAt: '2026-12-28T19:00:00.000Z' })
  takePayment(local, server, invoice([pay('p1', 50)]))
  expect(paymentsOf(local)[0]?.voidedAt).toBeTruthy()
  expect(paidTotal(local)).toBe(0)
})
