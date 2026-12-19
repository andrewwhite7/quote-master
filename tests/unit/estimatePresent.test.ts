import { describe, expect, it } from 'vitest'
import {
  approvalMoment,
  benefitLines,
  customerLinePrices,
  depositFactFromInvoice,
  depositStatus,
  presentOptions,
  publicCustomerQuote,
  recordedOptionTotal,
  showsLineBreakdown,
  startingOptionId,
  workLines,
} from '../../app/utils/estimatePresent'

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
  it('keeps the first occurrence of each trimmed feature or fallback name', () => {
    const labels = ['First', 'Second', ' First ']
    expect(benefitLines({ features: labels })).toEqual(['First', 'Second'])
    expect(benefitLines({ items: labels.map(name => ({ name })) })).toEqual(['First', 'Second'])
  })

  it('uses feature bullets and hides a warranty term the badge already states', () => {
    expect(benefitLines({
      warranty: '5-year spring warranty',
      features: ['Quiet drive', '5-year spring warranty', 'LiftMaster rail'],
      items: [{ name: 'Should not show', qty: 1, price: 10 }],
    })).toEqual(['Quiet drive', 'LiftMaster rail'])
  })

  it('falls back to stored line names when there are no features', () => {
    expect(benefitLines({
      items: [{ name: 'Lifetime DuraMaster Springs' }, { name: 'Chamberlain B2310 opener' }],
    })).toEqual(['Lifetime DuraMaster Springs', 'Chamberlain B2310 opener'])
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

  it('orders strictly high to low and leaves the badged mid-priced option mid-list', () => {
    const shown = presentOptions(options, 'high-low')
    expect(shown.map((o) => o.id)).toEqual(['best', 'better', 'good'])
    expect(shown[0]).toMatchObject({ name: 'LiftMaster 98022', recommended: false, total: 1949 })
    expect(shown[1]).toMatchObject({ recommended: true, badge: 'Most popular', total: 1149 })
  })

  it('presents a six-option quote $2,499 down to $500 with the badge in place', () => {
    const prices = [500, 1149, 799, 2499, 1599, 1999]
    const six = prices.map((p) => ({ id: `o${p}`, badge: p === 1149 ? 'Most popular' : '', items: [{ qty: 1, price: p }] }))
    const shown = presentOptions(six, 'high-low')
    expect(shown.map((o) => o.total)).toEqual([2499, 1999, 1599, 1149, 799, 500])
    expect(shown.filter((o) => o.recommended).map((o) => o.total)).toEqual([1149])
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

describe('startingOptionId', () => {
  it('preselects the only option and leaves a choice when there are several', () => {
    expect(startingOptionId(undefined, ['only'])).toBe('only')
    expect(startingOptionId(undefined, ['a', 'b'])).toBeUndefined()
    expect(startingOptionId('approved', ['a'])).toBe('approved')
  })
})

describe('customer line prices', () => {
  const option = {
    items: [
      { name: 'LiftMaster 2420L', qty: 1, price: 999 },
      { name: 'Install labor', qty: 2, price: 125 },
      { name: 'Unpriced' },
    ],
  }

  it('hides every line price unless the quote breakdown flag is on', () => {
    expect(customerLinePrices(option, false)).toEqual([])
    expect(customerLinePrices(option, undefined)).toEqual([])
    expect(customerLinePrices(option, null)).toEqual([])
    expect(customerLinePrices(option, 'true')).toEqual([])
  })

  it('shows stored line prices when the flag is on, and skips a missing price', () => {
    expect(customerLinePrices(option, true)).toEqual([
      { name: 'LiftMaster 2420L', price: 999 },
      { name: 'Install labor × 2', price: 250 },
      { name: 'Unpriced', price: null },
    ])
    expect(workLines(option)).toEqual(customerLinePrices(option, true))
  })

  it('uses one rule for a single line and for several lines', () => {
    const one = { items: [{ name: 'Spring', qty: 1, price: 799 }] }
    expect(showsLineBreakdown(one, true)).toBe(true)
    expect(showsLineBreakdown(one, false)).toBe(false)
    expect(showsLineBreakdown(option, true)).toBe(showsLineBreakdown(one, true))
    expect(showsLineBreakdown(option, false)).toBe(false)
  })
})

describe('public customer quote', () => {
  const quote = {
    si: false,
    o: [{
      id: 'better',
      name: 'LiftMaster belt',
      items: [{ name: 'LiftMaster 2420L', qty: 1, price: 999 }, { name: 'Labor', qty: 1, price: 250 }],
    }],
    a: [{ id: 'tune', name: 'Tune-up', price: 79 }],
  }

  it('drops line prices when the breakdown is off and keeps the option total', () => {
    const out = publicCustomerQuote(quote)
    expect(out.o[0]?.total).toBe(1249)
    expect(out.o[0]?.items).toEqual([{ name: 'LiftMaster 2420L', qty: 1 }, { name: 'Labor', qty: 1 }])
    expect(JSON.stringify(out.o)).not.toContain('"price"')
    expect(out.a).toEqual(quote.a)
    expect(recordedOptionTotal(out.o[0]!)).toBe(1249)
  })

  it('keeps line prices when the breakdown is on', () => {
    const on = { ...quote, si: true }
    const out = publicCustomerQuote(on)
    expect(out).toBe(on)
    expect(out.o[0]?.items[0]).toMatchObject({ price: 999 })
  })
})

describe('deposit status', () => {
  it('says nothing when there is no deposit on record', () => {
    expect(depositFactFromInvoice(null)).toBeNull()
    expect(depositFactFromInvoice({})).toBeNull()
    expect(depositFactFromInvoice({ deposit: { amount: 0 } })).toBeNull()
    expect(depositStatus(null)).toBeNull()
    expect(depositStatus(undefined)).toBeNull()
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
      deposit: null,
      next: "We'll text or call to lock in your time",
    })
  })

  it('keeps a stored option name and omits the deposit when none was recorded', () => {
    const moment = approvalMoment({
      optionName: 'LiftMaster 2420L',
      signedName: '  ',
      deposit: undefined,
    })
    expect(moment.option).toBe('LiftMaster 2420L')
    expect(moment.signed).toBe('Approved')
    expect(moment.deposit).toBeNull()
  })

  it('shows a deposit only from a real deposit fact', () => {
    expect(approvalMoment({
      optionName: 'High-Cycle',
      signedName: 'Casey Buyer',
      deposit: { amount: 200, due: 200 },
    }).deposit).toBe('Deposit due $200')
  })
})
