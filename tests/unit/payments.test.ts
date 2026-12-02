import { describe, expect, it } from 'vitest'
import type { Invoice, Payment } from '../../app/utils/types'
import {
  applyPayment, balanceOf, depositAmountFor, depositDue, isPaid, mergePayments,
  paidInMonth, paidTotal, paymentProblem, paymentsOf, statusOf, unpaidTotals,
} from '../../app/utils/payments'

const inv = (total: number, extra: Partial<Invoice> = {}): Invoice => ({
  id: 'inv1', number: 9001, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
  status: 'unpaid', jobId: 'job1', customer: { name: 'A', phone: '', email: '', address: '' },
  serviceAddress: '', description: '', items: [], total, ...extra,
})
const p = (amount: number, at: string, id = at, extra: Partial<Payment> = {}): Payment => ({ id, method: 'cash', amount, at, by: 'u1', ...extra })

describe('payments', () => {
  it('sums a deposit and a final payment, marking part paid then paid', () => {
    let i = inv(2000, { deposit: { type: 'percent', value: 50, amount: 1000, requestedAt: '2026-12-01T10:00:00Z' } })
    expect(depositDue(i)).toBe(1000)
    i = applyPayment(i, p(1000, '2026-12-01T12:00:00Z'))
    expect(i.status).toBe('partial')
    expect(paidTotal(i)).toBe(1000)
    expect(balanceOf(i)).toBe(1000)
    expect(depositDue(i)).toBe(0)
    expect(i.payment).toBeUndefined()
    i = applyPayment(i, p(1000, '2026-12-03T12:00:00Z'))
    expect(i.status).toBe('paid')
    expect(balanceOf(i)).toBe(0)
    expect(isPaid(i)).toBe(true)
    // The old single-payment field is kept for app versions before v2.
    expect(i.payment).toMatchObject({ amount: 2000 })
  })

  it('reads an old invoice that only has the single payment field', () => {
    const old = inv(1149, { status: 'paid', payment: p(1149, '2026-12-01T12:00:00Z', 'x') })
    expect(paymentsOf(old)).toHaveLength(1)
    expect(paidTotal(old)).toBe(1149)
    expect(statusOf(old)).toBe('paid')
  })

  it('never counts a payment twice when a copy also has the legacy field', () => {
    const one = p(500, '2026-12-01T12:00:00Z', 'a')
    const i = inv(1000, { status: 'partial', payments: [one], payment: one })
    expect(paidTotal(i)).toBe(500)
  })

  it('rejects overpayment and zero, allows any amount up to the balance', () => {
    const i = inv(1000, { payments: [p(300, '2026-12-01T12:00:00Z', 'a')] })
    expect(paymentProblem(i, 700)).toBeNull()
    expect(paymentProblem(i, 700.01)).toMatch(/more than the 700\.00 still due/)
    expect(paymentProblem(i, 0)).toMatch(/Enter the amount/)
    expect(paymentProblem(i, -5)).toMatch(/Enter the amount/)
  })
})

describe('deposits', () => {
  it('works out a fixed amount or a percentage, capped at the total', () => {
    expect(depositAmountFor(2000, 'amount', 500)).toBe(500)
    expect(depositAmountFor(2000, 'percent', 50)).toBe(1000)
    expect(depositAmountFor(2000, 'percent', 10)).toBe(200)
    expect(depositAmountFor(2000, 'percent', 150)).toBe(2000) // capped
    expect(depositAmountFor(2000, 'amount', 9999)).toBe(2000) // capped
    expect(depositAmountFor(2000, 'percent', -5)).toBe(0)
    expect(depositAmountFor(999.99, 'percent', 33)).toBe(330)
  })
  it('tracks what is left of the deposit as payments arrive', () => {
    const i = inv(1000, { deposit: { type: 'percent', value: 25, amount: 250, requestedAt: '2026-12-01T10:00:00Z' } })
    expect(depositDue(i)).toBe(250)
    const partial = applyPayment(i, p(100, '2026-12-01T12:00:00Z', 'a'))
    expect(depositDue(partial)).toBe(150)
    const rest = applyPayment(partial, p(900, '2026-12-01T13:00:00Z', 'b'))
    expect(depositDue(rest)).toBe(0)
  })
})

describe('money collected and owed', () => {
  const now = new Date(2026, 11, 15, 12)
  it('counts every payment in the month, including partial ones', () => {
    const a = inv(1000, { status: 'partial', payments: [p(400, '2026-12-02T10:00:00', 'a')] })
    const b = applyPayment(inv(500, { id: 'inv2' }), p(500, '2026-12-03T10:00:00', 'b'))
    const c = applyPayment(inv(500, { id: 'inv3' }), p(500, '2026-11-30T10:00:00', 'c')) // last month
    expect(paidInMonth([a, b, c], now)).toEqual({ total: 900, count: 2 })
  })
  it('owes only the balance on part-paid invoices', () => {
    const a = inv(1000, { status: 'partial', payments: [p(400, '2026-12-02T10:00:00', 'a')] })
    const b = applyPayment(inv(500, { id: 'inv2' }), p(500, '2026-12-03T10:00:00', 'b'))
    expect(unpaidTotals([a, b])).toEqual({ total: 600, count: 1 })
  })
})

describe('merging two copies', () => {
  it('keeps payments from both and removes the same one twice', () => {
    const a = p(300, '2026-12-01T10:00:00', 'a')
    const b = p(200, '2026-12-01T11:00:00', 'b')
    expect(mergePayments([a, b], [a]).map((x) => x.id)).toEqual(['a', 'b'])
  })
})
