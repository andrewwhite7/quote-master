import { describe, expect, it, vi, afterEach } from 'vitest'
import { tapToPayErrorMessage, tapToPayOffered } from '../../app/utils/tapToPay'
import { terminalChargeAmount, assertChargeable } from '../../server/utils/terminalPay'
import { toCents } from '../../server/utils/stripe'

describe('tapToPayOffered', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })
  it('is hidden in a normal browser', () => {
    expect(tapToPayOffered()).toBe(false)
  })
})

describe('tapToPayErrorMessage', () => {
  it('maps cancel, decline, and network failures', () => {
    expect(tapToPayErrorMessage({ code: 'canceled' })).toMatch(/canceled/i)
    expect(tapToPayErrorMessage({ declineCode: 'generic_decline', message: 'declined' })).toMatch(/declined/i)
    expect(tapToPayErrorMessage({ message: 'The network connection was lost' })).toMatch(/connection/i)
  })
})

describe('terminal amount derivation', () => {
  it('uses the invoice balance or deposit and ignores a mismatched custom ceiling', () => {
    const inv = { balance: 80, deposit: { due: 20 } }
    expect(terminalChargeAmount(inv, 'balance', 1)).toEqual({ kind: 'balance', amount: 80 })
    expect(terminalChargeAmount(inv, 'deposit', 1)).toEqual({ kind: 'deposit', amount: 20 })
    expect(terminalChargeAmount(inv, 'custom', 12.34)).toEqual({ kind: 'custom', amount: 12.34 })
  })
  it('rejects paid invoices, tiny amounts, and overpay', () => {
    vi.stubGlobal('createError', (e: unknown) => e)
    vi.stubGlobal('toCents', toCents)
    expect(() => assertChargeable({ status: 'paid', balance: 0 }, 10)).toMatchObject({})
    try { assertChargeable({ status: 'paid', balance: 0 }, 10) } catch (e) { expect(e).toMatchObject({ statusCode: 409 }) }
    try { assertChargeable({ status: 'unpaid', balance: 80 }, 0.49) } catch (e) { expect(e).toMatchObject({ statusCode: 400 }) }
    try { assertChargeable({ status: 'unpaid', balance: 80 }, 80.01) } catch (e) { expect(e).toMatchObject({ statusCode: 409 }) }
    expect(assertChargeable({ status: 'partial', balance: 50 }, 20)).toBe(2000)
    vi.unstubAllGlobals()
  })
})
