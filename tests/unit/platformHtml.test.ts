import { expect, it } from 'vitest'
import { dashboardHtml } from '../../server/utils/platformHtml'
import type { platformOverview } from '../../server/utils/platformOverview'

type Snapshot = Awaited<ReturnType<typeof platformOverview>>

function page(patch: Partial<Snapshot> = {}): string {
  const data: Snapshot = {
    companies: [],
    total: 0,
    new7: 0,
    new30: 0,
    trials: 0,
    paying: 0,
    money: null,
    stripeStatus: 'ready',
    ...patch,
  }
  return dashboardHtml(data)
}

it('fits the company table, formats money and dates, and styles failures', () => {
  const html = page({
    total: 1,
    companies: [{
      name: 'A very long demonstration company name <b> "quoted"',
      owners: ['person@example.com'],
      joined: '2026-12-10',
      trial: 'Ended',
      trialEnd: '2026-12-01',
      subscription: 'past_due',
      comped: true,
    }],
    money: { failed: 2, amounts: [{ currency: 'usd', mrr: 31600, month: 31600, all: 31600 }] },
  })
  expect(html).toContain('position: sticky')
  expect(html).toContain('Scroll sideways to see every column')
  expect(html).toContain('Joined (UTC)')
  expect(html).toContain('Dec 10, 2026')
  expect(html).toContain('Past due')
  expect(html).toContain('badge warn')
  expect(html).toContain('· Comped')
  expect(html).toContain('$316.00')
  expect(html).not.toContain('USD 316.00')
  expect(html).toContain('font-variant-numeric: tabular-nums')
  expect(html).toContain('attention hot')
  expect(html).toContain('prefers-color-scheme: dark')
  expect(html).toContain('#0f172a')
  expect(html).toContain('#f5f7fa')
  expect(html).toContain('Inter,')
  expect(html).toContain('repeat(2, minmax(0, 1fr))')
  expect(html).not.toContain('text-overflow: ellipsis')
  expect(html).toMatch(/\.name span, \.email span \{[^}]*overflow-wrap: anywhere/)
  expect(html).toContain('<dl class="overview">')
  expect(html).toContain('repeat(5, minmax(0, 1fr))')
  expect(html).toContain('grid-column: 1 / -1')
  expect(html).toContain('class="badge">Ended</span>')
  expect(html).toContain('#e8eef7')
  expect(html).toContain('&lt;b&gt;')
  expect(html).toContain('&quot;quoted&quot;')
  expect(html).not.toMatch(/<script/i)
  expect(html).not.toContain('<b>')
})

it('shows empty companies and empty subscription revenue', () => {
  const html = page({ money: { failed: 0, amounts: [] } })
  expect(html).toContain('No companies yet.')
  expect(html).not.toContain('Scroll sideways')
  expect(html).toContain('No subscription revenue recorded.')
  expect(html).toContain('Failed payments needing attention · 0')
  expect(html).not.toContain('attention hot')
})

it('withholds capped Stripe history and keeps an outage distinct', () => {
  expect(page({ stripeStatus: 'capped' })).toContain('totals are withheld')
  expect(page({ stripeStatus: 'unavailable' })).toContain('Stripe data unavailable.')
  expect(page({ stripeStatus: 'capped' })).not.toContain('Stripe data unavailable.')
})

it('labels a second currency when money is in more than one', () => {
  const html = page({
    money: {
      failed: 0,
      amounts: [
        { currency: 'usd', mrr: 31600, month: 0, all: 31600 },
        { currency: 'eur', mrr: 1000, month: 0, all: 1000 },
      ],
    },
  })
  expect(html).toContain('>USD<')
  expect(html).toContain('>EUR<')
  expect(html).toContain('$316.00')
})
