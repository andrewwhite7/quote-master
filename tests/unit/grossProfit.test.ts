import { describe, expect, it } from 'vitest'
import {
  costNum,
  jobRecordedPartsCost,
  linesPartsCost,
  paidRevenueInMonth,
  recordedCost,
  stripCostFields,
  summarizeMonthMoney,
  type CostInvoice,
  type CostJob,
  type CostQuote,
} from '../../app/utils/grossProfit'

const MONTH = '2026-12'
const ZONE = 'UTC'

function job(over: Partial<CostJob> & Pick<CostJob, 'id'>): CostJob {
  return {
    status: 'completed',
    quoteId: null,
    completedAt: '2026-12-10T15:00:00.000Z',
    updatedAt: '2026-12-10T15:00:00.000Z',
    items: [],
    partsCost: null,
    ...over,
  }
}

describe('recorded unit cost', () => {
  it('treats missing cost as not entered and zero as entered', () => {
    expect(recordedCost(undefined)).toBeNull()
    expect(recordedCost(null)).toBeNull()
    expect(recordedCost(-1)).toBeNull()
    expect(recordedCost(0)).toBe(0)
    expect(recordedCost(12.5)).toBe(12.5)
  })

  it('clears a blank unit-cost input and rejects negative or junk values', () => {
    expect(costNum('')).toBeUndefined()
    expect(costNum('  ')).toBeUndefined()
    expect(costNum('-')).toBeUndefined()
    expect(costNum('-1')).toBeUndefined()
    expect(costNum('abc')).toBeUndefined()
    expect(costNum('0')).toBe(0)
    expect(costNum('12.5')).toBe(12.5)
  })
})

describe('line parts cost', () => {
  it('multiplies unit cost by quantity', () => {
    expect(linesPartsCost([
      { qty: 2, cost: 10 },
      { qty: 3, cost: 4.5 },
    ])).toEqual({ cost: 33.5, recorded: true })
  })

  it('ignores lines with no cost and reports recorded when any line has one', () => {
    expect(linesPartsCost([
      { qty: 2, cost: 10 },
      { qty: 1 },
    ])).toEqual({ cost: 20, recorded: true })
  })

  it('is not recorded when every cost is missing', () => {
    expect(linesPartsCost([{ qty: 2 }, { qty: 1, cost: undefined }])).toEqual({ cost: 0, recorded: false })
  })
})

describe('job parts cost', () => {
  it('adds a one-off job parts cost on top of line costs', () => {
    const recorded = jobRecordedPartsCost(job({
      id: 'j1',
      items: [{ qty: 2, cost: 15 }],
      partsCost: 8,
    }))
    expect(recorded).toEqual({ cost: 38, recorded: true })
  })

  it('falls back to the sold quote when the job has no recorded cost', () => {
    const quote: CostQuote = {
      id: 'q1',
      optionId: 'b',
      addOnIds: ['a1'],
      options: [{ id: 'b', items: [{ qty: 1, cost: 40 }] }],
      addOns: [{ id: 'a1', cost: 5 }, { id: 'a2', cost: 99 }],
    }
    expect(jobRecordedPartsCost(job({ id: 'j1', quoteId: 'q1' }), quote)).toEqual({ cost: 45, recorded: true })
  })
})

describe('paid revenue', () => {
  it('sums every payment in the month in the given time zone', () => {
    const invoices: CostInvoice[] = [
      { payments: [{ amount: 100, at: '2026-12-02T15:00:00.000Z' }, { amount: 50, at: '2026-11-30T15:00:00.000Z' }] },
      { payment: { amount: 25, at: '2026-12-20T15:00:00.000Z' } },
    ]
    expect(paidRevenueInMonth(invoices, MONTH, ZONE)).toBe(125)
  })
})

describe('monthly gross profit', () => {
  it('subtracts full recorded costs from paid revenue', () => {
    const money = summarizeMonthMoney({
      jobs: [
        job({ id: 'j1', items: [{ qty: 2, cost: 20 }] }),
        job({ id: 'j2', items: [{ qty: 1, cost: 10 }], partsCost: 5 }),
      ],
      invoices: [{ payments: [{ amount: 400, at: '2026-12-12T12:00:00.000Z' }] }],
      month: MONTH,
      timeZone: ZONE,
    })
    expect(money.jobsDone).toBe(2)
    expect(money.paidRevenue).toBe(400)
    expect(money.partsCost).toBe(55)
    expect(money.grossProfit).toBe(345)
    expect(money.jobsWithCost).toBe(2)
    expect(money.jobsForCost).toBe(2)
  })

  it('keeps a partial month visible and counts coverage', () => {
    const money = summarizeMonthMoney({
      jobs: [
        job({ id: 'j1', items: [{ qty: 1, cost: 30 }] }),
        job({ id: 'j2', items: [{ qty: 1 }] }),
      ],
      invoices: [{ payments: [{ amount: 200, at: '2026-12-12T12:00:00.000Z' }] }],
      month: MONTH,
      timeZone: ZONE,
    })
    expect(money.jobsWithCost).toBe(1)
    expect(money.jobsForCost).toBe(2)
    expect(money.partsCost).toBe(30)
    expect(money.grossProfit).toBe(170)
  })

  it('returns null gross profit when no costs are entered', () => {
    const money = summarizeMonthMoney({
      jobs: [job({ id: 'j1', items: [{ qty: 2 }] })],
      invoices: [{ payments: [{ amount: 180, at: '2026-12-12T12:00:00.000Z' }] }],
      month: MONTH,
      timeZone: ZONE,
    })
    expect(money.paidRevenue).toBe(180)
    expect(money.partsCost).toBeNull()
    expect(money.grossProfit).toBeNull()
    expect(money.jobsWithCost).toBe(0)
  })

  it('does not count unfinished jobs or another month', () => {
    const money = summarizeMonthMoney({
      jobs: [
        job({ id: 'open', status: 'in_progress', items: [{ qty: 1, cost: 90 }] }),
        job({ id: 'old', completedAt: '2026-11-02T12:00:00.000Z', items: [{ qty: 1, cost: 90 }] }),
      ],
      invoices: [],
      month: MONTH,
      timeZone: ZONE,
    })
    expect(money.jobsDone).toBe(0)
    expect(money.grossProfit).toBeNull()
  })
})

describe('tech cost stripping', () => {
  it('removes cost, partsCost, and grossProfit from a payload', () => {
    const cleaned = stripCostFields({
      price: 100,
      cost: 40,
      partsCost: 12,
      grossProfit: 50,
      unitCost: 40,
      items: [{ name: 'Spring', cost: 9, price: 20 }],
    })
    expect(cleaned).toEqual({ price: 100, items: [{ name: 'Spring', price: 20 }] })
    expect(JSON.stringify(cleaned)).not.toMatch(/cost|grossProfit/i)
  })
})
