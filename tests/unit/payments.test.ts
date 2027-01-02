import { describe, expect, it } from 'vitest'
import type { Invoice, Payment } from '../../app/utils/types'
import { money } from '../../app/utils/helpers'
import {
  applyPayment, applyVoid, balanceOf, customerMethodPhrase, customerPayState, depositAmountFor, depositDue, isPaid, mergePayments,
  paidInMonth, paidTotal, payAmountFor, paymentKey, paymentProblem, paymentsOf, statusOf, unpaidTotals, VOID_REASON_MAX, voidPaymentProblem, voidReasonProblem,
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

  it('keeps unpaid, part paid, and paid distinct so the paid banner can follow status', () => {
    expect(statusOf(inv(200))).toBe('unpaid')
    expect(statusOf(inv(200, { payments: [p(25, '2026-12-01T12:00:00Z')] }))).toBe('partial')
    expect(statusOf(inv(200, { payments: [p(200, '2026-12-01T12:00:00Z')] }))).toBe('paid')
  })

  it('labels a $0 invoice with a $0 balance as paid, not unpaid', () => {
    const zero = inv(0)
    expect(balanceOf(zero)).toBe(0)
    expect(isPaid(zero)).toBe(true)
    expect(statusOf(zero)).toBe('paid')
    expect(statusOf(inv(0.004))).toBe('paid')
    expect(statusOf(inv(25))).toBe('unpaid')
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
    expect(paymentProblem(i, -5)).toBe('Amount must be more than $0.')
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

describe('pay amount pre-fill (?pay=1 and the money bar)', () => {
  const dep = (amount: number) => ({ type: 'amount' as const, value: amount, amount, requestedAt: '2026-12-01T10:00:00Z' })
  it('is the deposit while the deposit is unpaid', () => {
    expect(payAmountFor(inv(1249, { deposit: dep(100) }))).toBe(100)
  })
  it('is the balance once the deposit is paid and a balance remains', () => {
    const i = applyPayment(inv(1249, { deposit: dep(100) }), p(100, '2026-12-01T12:00:00Z', 'a'))
    expect(payAmountFor(i)).toBe(1149)
  })
  it('is the balance when there is no deposit', () => {
    expect(payAmountFor(inv(1249))).toBe(1249)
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

describe('customer pay page, from the payments', () => {
  const pay = (amount: number, method: string, at: string) => ({ amount, method, at })

  it('marks paid in full from the sum, including a deposit plus the rest', () => {
    const s = customerPayState(1149, [
      pay(500, 'cash', '2026-12-01T12:00:00Z'),
      pay(649, 'card', '2026-12-02T15:00:00Z'),
    ])
    expect(s.status).toBe('paid')
    expect(s.paid).toBe(1149)
    expect(s.balance).toBe(0)
    expect(s.stillDue).toBeNull()
    expect(s.paidSoFar).toBeNull()
    expect(s.method).toBe('Cash and card')
    expect(s.paidAt).toBe('2026-12-02T15:00:00Z')
  })

  it('sums cents without float drift', () => {
    const s = customerPayState(20.3, [pay(10.1, 'check', '2026-12-01T12:00:00Z'), pay(10.2, 'check', '2026-12-01T13:00:00Z')])
    expect(s.paid).toBe(20.3)
    expect(s.balance).toBe(0)
    expect(s.status).toBe('paid')
    expect(s.method).toBe('Check')
  })

  it('leads with the amount still due while a balance remains', () => {
    const s = customerPayState(1000, [pay(400, 'cash', '2026-12-01T12:00:00Z')])
    expect(s.status).toBe('partial')
    expect(s.paid).toBe(400)
    expect(s.balance).toBe(600)
    expect(s.stillDue).toBe(money(600))
    expect(s.paidSoFar).toBe(`Paid so far ${money(400)}`)
    expect(s.method).toBeNull()
  })

  it('keeps a one-cent balance as part paid', () => {
    const s = customerPayState(100, [pay(99.99, 'card', '2026-12-01T12:00:00Z')])
    expect(s.status).toBe('partial')
    expect(s.paid).toBe(99.99)
    expect(s.balance).toBe(0.01)
    expect(s.stillDue).toBe(money(0.01))
    expect(s.paidSoFar).toBe(`Paid so far ${money(99.99)}`)
  })

  it('is unpaid when nothing has been paid, whatever a status flag might say', () => {
    const s = customerPayState(1149, [])
    expect(s.status).toBe('unpaid')
    expect(s.paid).toBe(0)
    expect(s.balance).toBe(1149)
    expect(s.stillDue).toBeNull()
    expect(s.paidSoFar).toBeNull()
  })

  it('reads an old invoice that only stored one payment', () => {
    const old = inv(1149, { status: 'unpaid', payment: p(1149, '2026-12-01T12:00:00Z', 'x', { method: 'check' }) })
    const s = customerPayState(old.total, paymentsOf(old))
    expect(s.status).toBe('paid')
    expect(s.paid).toBe(1149)
    expect(s.method).toBe('Check')
  })

  it('never names a payment provider', () => {
    for (const method of ['zelle', 'Zelle', 'venmo', 'Venmo', 'stripe', 'Stripe', 'PayPal', 'card processor']) {
      const s = customerPayState(80, [pay(80, method, '2026-12-01T12:00:00Z')])
      expect(s.method).toBe('Paid online')
      expect(s.method?.toLowerCase()).not.toContain(method.toLowerCase().split(' ')[0])
    }
    expect(customerMethodPhrase(['card'])).toBe('Card')
    expect(customerMethodPhrase(['CASH'])).toBe('Cash')
    expect(customerMethodPhrase(['card', 'check', 'venmo'])).toBe('Card, check and online')
    expect(customerPayState(80, [pay(40, 'card', '2026-12-01T12:00:00Z'), pay(40, 'venmo', '2026-12-02T12:00:00Z')]).method).toBe('Card and online')
    expect(customerPayState(80, [pay(40, 'cash', '2026-12-01T12:00:00Z'), pay(40, '', '2026-12-02T12:00:00Z')]).method).toBe('Cash')
  })

  it('shows two digits for cents and none for whole dollars', () => {
    expect(money(143.5)).toBe('$143.50')
    expect(money(143.5)).toBe(money(143.50))
    expect(money(187.25)).toBe('$187.25')
    expect(money(0.1)).toBe('$0.10')
    expect(money(799)).toBe('$799')
    expect(money(1149)).toBe('$1,149')
    const s = customerPayState(200, [pay(50.5, 'cash', '2026-12-01T12:00:00Z')])
    expect(s.paid).toBe(50.5)
    expect(s.balance).toBe(149.5)
    expect(s.stillDue).toBe('$149.50')
    expect(s.paidSoFar).toBe('Paid so far $50.50')
  })

  it('drops a blank method and hides the row when every method is blank', () => {
    expect(customerMethodPhrase([undefined, null, '', '   '])).toBeNull()
    expect(customerMethodPhrase(['card', null, '  '])).toBe('Card')
    const s = customerPayState(80, [{ amount: 80, at: '2026-12-01T12:00:00Z' }])
    expect(s.status).toBe('paid')
    expect(s.paid).toBe(80)
    expect(s.method).toBeNull()
  })
})

describe('merging two copies', () => {
  it('keeps payments from both and removes the same one twice', () => {
    const a = p(300, '2026-12-01T10:00:00', 'a')
    const b = p(200, '2026-12-01T11:00:00', 'b')
    expect(mergePayments([a, b], [a]).map((x) => x.id)).toEqual(['a', 'b'])
    const office = p(20, '2026-12-01T10:05:00', 'office')
    const offline = p(15, '2026-12-01T10:00:00', 'tech')
    expect(mergePayments([office], [offline]).map((x) => x.id)).toEqual(['tech', 'office'])
  })

  it('keeps a voided copy when the other list still has the payment as active', () => {
    const live = p(40, '2026-12-01T10:00:00Z', 'p1')
    const voided = { ...live, voidedAt: '2026-12-01T11:00:00Z', voidReason: 'Entered twice', voidedBy: 'owner' }
    expect(mergePayments([live], [voided])[0]).toMatchObject({ id: 'p1', voidReason: 'Entered twice' })
    expect(mergePayments([voided], [live])[0]?.voidedAt).toBe('2026-12-01T11:00:00Z')
  })
})

describe('voiding a recorded payment', () => {
  it('takes a voided payment out of paid total, balance, and status, and keeps it in history', () => {
    let i = applyPayment(inv(100, { status: 'unpaid' }), p(100, '2026-12-01T12:00:00Z', 'full'))
    expect(statusOf(i)).toBe('paid')
    i = applyVoid(i, 'full', 'Entered twice', 'owner-1', '2026-12-01T13:00:00Z')
    expect(paymentsOf(i)).toHaveLength(1)
    expect(paymentsOf(i)[0]).toMatchObject({ id: 'full', voidReason: 'Entered twice', voidedBy: 'owner-1' })
    expect(paidTotal(i)).toBe(0)
    expect(balanceOf(i)).toBe(100)
    expect(statusOf(i)).toBe('unpaid')
    expect(i.payment).toBeUndefined()
  })

  it('moves Paid back to Part paid when one of two payments is voided', () => {
    let i = applyPayment(inv(100), p(40, '2026-12-01T12:00:00Z', 'a'))
    i = applyPayment(i, p(60, '2026-12-01T13:00:00Z', 'b'))
    expect(statusOf(i)).toBe('paid')
    i = applyVoid(i, paymentKey(i.payments![1]!), 'Wrong amount', 'owner-1', '2026-12-01T14:00:00Z')
    expect(paidTotal(i)).toBe(40)
    expect(balanceOf(i)).toBe(60)
    expect(statusOf(i)).toBe('partial')
  })

  it('lets the office record a replacement with a new payment id after a void', () => {
    let i = applyPayment(inv(80), p(80, '2026-12-01T12:00:00Z', 'wrong'))
    i = applyVoid(i, 'wrong', 'Wrong amount', 'owner-1', '2026-12-01T13:00:00Z')
    i = applyPayment(i, p(80, '2026-12-01T14:00:00Z', 'right'))
    expect(paidTotal(i)).toBe(80)
    expect(statusOf(i)).toBe('paid')
    expect(paymentsOf(i).map((x) => x.id)).toEqual(['wrong', 'right'])
  })

  it('does not count a voided payment in monthly collected totals', () => {
    const now = new Date(2026, 11, 15, 12)
    let i = applyPayment(inv(50), p(50, '2026-12-03T10:00:00', 'gone'))
    i = applyVoid(i, 'gone', 'Entered twice', 'owner-1', '2026-12-03T11:00:00')
    expect(paidInMonth([i], now)).toEqual({ total: 0, count: 0 })
  })

  it('refuses a card payment and a blank reason', () => {
    const card = inv(80, { payments: [p(80, '2026-12-01T12:00:00Z', 'card-1', { method: 'card', by: 'stripe', stripe: { sessionId: 'cs_1', paymentIntentId: 'pi_1' } })] })
    expect(voidPaymentProblem(card, 'card-1', 'Entered twice')).toMatch(/Stripe/)
    const cash = applyPayment(inv(80), p(80, '2026-12-01T12:00:00Z', 'cash-1'))
    expect(voidPaymentProblem(cash, 'cash-1', '  ')).toMatch(/reason/)
  })

  it('accepts a 200-character void reason and rejects 201', () => {
    expect(VOID_REASON_MAX).toBe(200)
    expect(voidReasonProblem('a'.repeat(200))).toBeNull()
    expect(voidReasonProblem('a'.repeat(201))).toMatch(/200 characters/)
    expect(voidReasonProblem('b'.repeat(250))).toBe('Keep the reason to 200 characters or fewer.')
  })

  it('hides a voided payment from the customer pay state', () => {
    const s = customerPayState(100, [
      { amount: 40, method: 'cash', at: '2026-12-01T12:00:00Z' },
      { amount: 60, method: 'check', at: '2026-12-01T13:00:00Z', voidedAt: '2026-12-01T14:00:00Z' },
    ])
    expect(s.status).toBe('partial')
    expect(s.paid).toBe(40)
    expect(s.balance).toBe(60)
  })
})
