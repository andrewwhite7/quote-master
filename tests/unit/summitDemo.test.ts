import { expect, it } from 'vitest'
import { summitDemo } from '../../scripts/summit-demo.mjs'
import { summarizeReports, toReportFacts } from '../../app/utils/reportMetrics'
import { waitingQuotes } from '../../app/utils/todayHome'
import { balanceOf, paidInMonth } from '../../app/utils/payments'
import type { Invoice } from '../../app/utils/types'

it('keeps working records small, scheduled and linked at the year boundary', () => {
  const demo = summitDemo('2027-01-01')
  expect(demo).toEqual(summitDemo('2027-01-01'))
  expect(demo.customers).toHaveLength(8)
  expect(demo.quotes).toHaveLength(8)
  expect(waitingQuotes(demo.quotes)).toBe(3)
  expect(demo.quotes[0]?.options.map(o => o.tier)).toEqual(['Good', 'Better', 'Best'])
  expect(demo.jobs.map(j => j.scheduledDate)).toEqual([
    '2027-01-01', '2027-01-01', '2027-01-02', '2026-12-30', '2026-12-31',
  ])
  for (const q of demo.quotes.filter(q => q.approval)) {
    expect(demo.jobs.filter(j => j.quoteId === q.id)).toHaveLength(1)
  }
  const invoices = demo.invoices as Invoice[]
  expect(invoices.map(balanceOf)).toEqual([0, 1200])
  expect(paidInMonth(invoices, new Date(2027, 0, 1)).total).toBe(4200)
  const report = summarizeReports({
    facts: toReportFacts(demo.settings.summitHistory), month: '2026-12', timeZone: 'America/Denver', validDays: 30,
  })
  expect(report).toMatchObject({ sent: 40, soldCount: 24, averageTicket: 850, totalSold: 20400, closeRate: 0.6 })
})
