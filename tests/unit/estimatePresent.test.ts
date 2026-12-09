import { describe, expect, it } from 'vitest'
import {
  approvalMoment,
  benefitLines,
  customerFacingText,
  depositFactFromInvoice,
  depositStatus,
  presentOptions,
  recordedOptionTotal,
} from '../../app/utils/estimatePresent'

describe('customerFacingText', () => {
  it('drops supplier names and keeps DuraMaster', () => {
    expect(customerFacingText('LiftMaster 2420L opener')).toBe('2420L opener')
    expect(customerFacingText('LiftMaster quiet drive')).toBe('Quiet drive')
    expect(customerFacingText("Chamberlain's B2310 opener")).toBe('B2310 opener')
    expect(customerFacingText('Lifetime DuraMaster springs')).toBe('Lifetime DuraMaster springs')
    expect(customerFacingText('DuraMaster LiftMaster springs')).toBe('DuraMaster springs')
  })

  it('returns empty for missing text', () => {
    expect(customerFacingText(undefined)).toBe('')
    expect(customerFacingText(null)).toBe('')
    expect(customerFacingText(12)).toBe('')
  })
})

describe('recordedOptionTotal', () => {
  it('sums only stored line prices', () => {
    expect(recordedOptionTotal({ items: [{ qty: 2, price: 10 }, { qty: 1, price: 5.5 }] })).toBe(25.5)
  })

  it('is zero when items or prices are missing, and does not invent one', () => {
    expect(recordedOptionTotal(null)).toBe(0)
    expect(recordedOptionTotal({})).toBe(0)
    expect(recordedOptionTotal({ items: null })).toBe(0)
    expect(recordedOptionTotal({ items: [{ name: 'Work' }] })).toBe(0)
  })
})

describe('benefitLines', () => {
  it('uses feature bullets and hides a warranty term the badge already states', () => {
    expect(benefitLines({
      warranty: '5-year spring warranty',
      features: ['Quiet drive', '5-year spring warranty', 'LiftMaster rail'],
      items: [{ name: 'Should not show', qty: 1, price: 10 }],
    })).toEqual(['Quiet drive', 'Rail'])
  })

  it('falls back to stored line names when there are no features', () => {
    expect(benefitLines({
      items: [{ name: 'Lifetime DuraMaster Springs' }, { name: 'Chamberlain B2310 opener' }],
    })).toEqual(['Lifetime DuraMaster Springs', 'B2310 opener'])
  })

  it('is empty when the option has neither features nor items', () => {
    expect(benefitLines(null)).toEqual([])
    expect(benefitLines({ features: null, items: undefined })).toEqual([])
  })
})

describe('presentOptions', () => {
  const options = [
    { id: 'good', tier: 'Good', name: 'Standard', badge: '', features: ['Basic'], items: [{ qty: 1, price: 799 }] },
    { id: 'better', tier: 'Better', name: 'High-Cycle', badge: 'Most popular', features: ['Lasts longer'], items: [{ qty: 1, price: 1149 }] },
    { id: 'best', tier: 'Best', name: 'LiftMaster 98022', badge: '', features: ['Wall mount'], items: [{ qty: 1, price: 1949 }] },
  ]

  it('puts the recommended option first and keeps the rest in price order', () => {
    const shown = presentOptions(options, 'high-low')
    expect(shown.map((o) => o.id)).toEqual(['better', 'best', 'good'])
    expect(shown[0]).toMatchObject({ recommended: true, badge: 'Most popular', total: 1149 })
    expect(shown[1]).toMatchObject({ name: '98022', recommended: false, total: 1949 })
  })

  it('survives a quote with no options, a null option, and an option with no id', () => {
    expect(presentOptions(undefined, 'high-low')).toEqual([])
    expect(presentOptions([null, { name: 'Nameless' }, { id: 'ok', name: 'Real', items: [] }], 'as-built').map((o) => o.id)).toEqual(['ok'])
  })

  it('does not put a dollar amount on a benefit line', () => {
    const [first] = presentOptions(options, 'low-high')
    expect(first?.benefits.join(' ')).not.toMatch(/\$/)
  })
})

describe('deposit status', () => {
  it('says nothing was requested when the invoice has no deposit', () => {
    expect(depositFactFromInvoice(null)).toBeNull()
    expect(depositFactFromInvoice({})).toBeNull()
    expect(depositFactFromInvoice({ deposit: { amount: 0 } })).toBeNull()
    expect(depositStatus(null)).toBe('No deposit requested')
  })

  it('uses the stored deposit and payments, not a guessed amount', () => {
    const fact = depositFactFromInvoice({
      total: 1000,
      deposit: { type: 'amount', value: 200, amount: 200, requestedAt: '2026-12-01T00:00:00.000Z' },
      payments: [{ amount: 50, method: 'cash', at: '2026-12-02T00:00:00.000Z', by: 'office' }],
    })
    expect(fact).toEqual({ amount: 200, due: 150 })
    expect(depositStatus(fact)).toBe('Deposit $150 still due')
    expect(depositStatus({ amount: 200, due: 0 })).toBe('Deposit $200 received')
    expect(depositStatus({ amount: 200, due: 200 })).toBe('Deposit due $200')
  })
})

describe('approvalMoment', () => {
  it('names the chosen option, the signer, the deposit, and the next step', () => {
    expect(approvalMoment({
      optionName: 'High-Cycle',
      signedName: 'Casey Buyer',
      deposit: null,
    })).toEqual({
      title: "You're approved",
      option: 'High-Cycle',
      signed: 'Approved by Casey Buyer',
      deposit: 'No deposit requested',
      next: "We'll be in touch to schedule",
    })
  })

  it('does not invent an option name or a deposit', () => {
    const moment = approvalMoment({ optionName: 'LiftMaster', signedName: '  ', deposit: undefined })
    expect(moment.option).toBe('the option you chose')
    expect(moment.signed).toBe('Approved')
    expect(moment.deposit).toBe('No deposit requested')
    expect(moment.option).not.toMatch(/LiftMaster/)
  })
})
