import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  factsFromStoredQuotes,
  formatPercent,
  versusTarget,
  isReportMonth,
  monthKey,
  reportMonthChoices,
  summarizeReports,
  techReportsRedirect,
  toReportFacts,
  validDaysOf,
  type ReportQuoteFact,
} from '../../app/utils/reportMetrics'

const MONTH = '2026-12'
const ZONE = 'UTC'
const NOW = new Date('2026-12-16T18:00:00.000Z')

function fact(over: Partial<ReportQuoteFact> & Pick<ReportQuoteFact, 'id'>): ReportQuoteFact {
  return {
    status: 'sent',
    createdAt: '2026-12-02T15:00:00.000Z',
    lastSentAt: '2026-12-02T15:00:00.000Z',
    declinedAt: null,
    approvedAt: null,
    optionId: null,
    approvalTotal: null,
    options: [
      { id: 'g', tier: 'Good' },
      { id: 'b', tier: 'Better' },
      { id: 't', tier: 'Best' },
    ],
    firstSentAt: '2026-12-02T15:00:00.000Z',
    linkExpiresAt: '2027-01-02T15:00:00.000Z',
    ...over,
  }
}

function summarize(facts: ReportQuoteFact[], validDays = 30) {
  return summarizeReports({ facts, month: MONTH, timeZone: ZONE, validDays, now: NOW })
}

describe('report month window', () => {
  it('buckets by the device time zone and offers the last 12 months', () => {
    expect(monthKey('2026-12-01T05:30:00.000Z', 'America/Chicago')).toBe('2026-11')
    expect(monthKey('2026-12-01T07:30:00.000Z', 'America/Chicago')).toBe('2026-12')
    const choices = reportMonthChoices(NOW, ZONE)
    expect(choices).toHaveLength(12)
    expect(choices[0]).toBe('2026-12')
    expect(choices[11]).toBe('2026-01')
    expect(isReportMonth('2026-12', NOW, ZONE)).toBe(true)
    expect(isReportMonth('2026-01', NOW, ZONE)).toBe(true)
    expect(isReportMonth('2025-12', NOW, ZONE)).toBe(false)
    expect(isReportMonth('2027-01', NOW, ZONE)).toBe(false)
    expect(isReportMonth('nope', NOW, ZONE)).toBe(false)
  })
})

describe('close rate, declined, and expired', () => {
  it('does not divide by zero when nothing was sent', () => {
    const summary = summarize([])
    expect(summary.closeRate).toBeNull()
    expect(summary.sent).toBe(0)
    expect(summary.approved).toBe(0)
    expect(summary.declined).toBe(0)
    expect(summary.expired).toBe(0)
    expect(summary.empty).toBe(true)
    expect(formatPercent(summary.closeRate)).toBe('—')
    expect(formatPercent(0)).toBe('0%')
    expect(versusTarget(0.14, 0.15)).toBe('1 point under target')
    expect(versusTarget(0.16, 0.15)).toBe('1 point over target')
    expect(versusTarget(0.10, 0.15)).toBe('5 points under target')
    expect(versusTarget(0.15, 0.15)).toBe('On target')
    expect(Number.isFinite(summary.closeRate ?? 0)).toBe(true)
  })

  it('counts approved, declined, and expired without overlap, and leaves drafts out', () => {
    const summary = summarize([
      fact({ id: 'won', status: 'approved', approvedAt: '2026-12-10T00:00:00.000Z', optionId: 'b', approvalTotal: 400 }),
      fact({ id: 'lost', status: 'declined', declinedAt: '2026-12-05T00:00:00.000Z', linkExpiresAt: '2026-12-01T00:00:00.000Z' }),
      fact({ id: 'old', status: 'sent', linkExpiresAt: '2026-12-10T00:00:00.000Z' }),
      fact({ id: 'waiting', status: 'sent' }),
      fact({ id: 'draft', status: 'draft', lastSentAt: '2026-12-03T00:00:00.000Z', firstSentAt: '2026-12-03T00:00:00.000Z' }),
      fact({ id: 'gone', deleted: true }),
      fact({ id: 'other-month', firstSentAt: '2026-11-02T00:00:00.000Z', lastSentAt: '2026-11-02T00:00:00.000Z' }),
      fact({ id: 'status-only', status: 'sent', firstSentAt: null, lastSentAt: null }),
    ])
    expect(summary.sent).toBe(4)
    expect(summary.approved).toBe(1)
    expect(summary.declined).toBe(1)
    expect(summary.expired).toBe(1)
    expect(summary.open).toBe(1)
    expect(summary.approved + summary.declined + summary.expired + summary.open).toBe(summary.sent)
    expect(summary.closeRate).toBe(0.25)
    expect(summary.empty).toBe(false)
  })

  it('keeps a resend in the month of the first send', () => {
    const summary = summarize([
      fact({
        id: 'resent',
        firstSentAt: '2026-11-20T00:00:00.000Z',
        lastSentAt: '2026-12-04T00:00:00.000Z',
        status: 'approved',
        approvedAt: '2026-12-04T00:00:00.000Z',
        optionId: 'g',
        approvalTotal: 100,
      }),
    ])
    expect(summary.sent).toBe(0)
    expect(summary.closeRate).toBeNull()
    expect(summary.soldCount).toBe(1)
    expect(summary.totalSold).toBe(100)
  })

  it('keeps sent-this-month close-rate counts separate from approved-this-month sold counts', () => {
    const summary = summarize([
      fact({ id: 'sent-open', status: 'sent' }),
      fact({ id: 'sent-won', status: 'approved', approvedAt: '2026-12-10T00:00:00.000Z', optionId: 'b', approvalTotal: 400 }),
      fact({
        id: 'older-send',
        status: 'approved',
        firstSentAt: '2026-11-02T00:00:00.000Z',
        lastSentAt: '2026-11-02T00:00:00.000Z',
        approvedAt: '2026-12-11T00:00:00.000Z',
        optionId: 'g',
        approvalTotal: 200,
      }),
    ])
    expect(summary.sent).toBe(2)
    expect(summary.approved).toBe(1)
    expect(summary.closeRate).toBe(0.5)
    expect(summary.soldCount).toBe(2)
    expect(summary.totalSold).toBe(600)
  })

  it('counts a later approval in the month the quote was sent', () => {
    const summary = summarize([
      fact({
        id: 'later',
        status: 'approved',
        approvedAt: '2027-01-03T00:00:00.000Z',
        optionId: 't',
        approvalTotal: 900,
      }),
    ])
    expect(summary.sent).toBe(1)
    expect(summary.approved).toBe(1)
    expect(summary.closeRate).toBe(1)
    expect(summary.soldCount).toBe(0)
    expect(summary.averageTicket).toBeNull()
  })

  it('uses the link expiry when present, otherwise the quote validity', () => {
    const aged = fact({
      id: 'aged',
      createdAt: '2026-10-01T00:00:00.000Z',
      linkExpiresAt: null,
    })
    expect(summarize([aged], 30).expired).toBe(1)
    expect(summarize([{ ...aged, linkExpiresAt: '2027-06-01T00:00:00.000Z' }], 30).expired).toBe(0)
    expect(summarize([{ ...aged, linkExpiresAt: '2027-06-01T00:00:00.000Z' }], 30).open).toBe(1)
  })

  it('does not treat a reopened quote as declined', () => {
    const summary = summarize([
      fact({ id: 'back', status: 'sent', declinedAt: '' }),
    ])
    expect(summary.declined).toBe(0)
    expect(summary.open).toBe(1)
  })
})

describe('average ticket and option mix', () => {
  it('averages the approval total and ignores invoices, drafts, and missing totals', () => {
    const summary = summarize([
      fact({ id: 'a', status: 'approved', approvedAt: '2026-12-08T00:00:00.000Z', optionId: 'g', approvalTotal: 100, firstSentAt: null, lastSentAt: null }),
      fact({ id: 'b', status: 'approved', approvedAt: '2026-12-09T00:00:00.000Z', optionId: 'b', approvalTotal: 300, firstSentAt: null, lastSentAt: null }),
      fact({ id: 'zero', status: 'approved', approvedAt: '2026-12-09T00:00:00.000Z', optionId: 't', approvalTotal: 0, firstSentAt: null, lastSentAt: null }),
      fact({ id: 'blank', status: 'approved', approvedAt: '2026-12-09T00:00:00.000Z', optionId: 'g', approvalTotal: null, firstSentAt: null, lastSentAt: null }),
      fact({ id: 'draft', status: 'draft', approvedAt: '2026-12-09T00:00:00.000Z', optionId: 'g', approvalTotal: 5000 }),
    ])
    expect(summary.soldCount).toBe(3)
    expect(summary.totalSold).toBe(400)
    expect(summary.averageTicket).toBe(133.33)
    expect(summary.sent).toBe(0)
    expect(summary.closeRate).toBeNull()
    expect(summary.empty).toBe(false)
  })

  it('maps Good, Better, and Best and leaves a custom tier as Other', () => {
    const summary = summarize([
      fact({ id: '1', status: 'approved', approvedAt: '2026-12-01T00:00:00.000Z', optionId: 'g', approvalTotal: 10, options: [{ id: 'g', tier: ' GOOD ' }] }),
      fact({ id: '2', status: 'approved', approvedAt: '2026-12-02T00:00:00.000Z', optionId: 'b', approvalTotal: 10, options: [{ id: 'b', tier: 'better' }] }),
      fact({ id: '3', status: 'approved', approvedAt: '2026-12-03T00:00:00.000Z', optionId: 't', approvalTotal: 10, options: [{ id: 't', tier: 'Best' }] }),
      fact({ id: '4', status: 'approved', approvedAt: '2026-12-04T00:00:00.000Z', optionId: 'x', approvalTotal: 10, options: [{ id: 'x', tier: 'Premium' }] }),
    ].map((q) => ({ ...q, firstSentAt: null, lastSentAt: null })))
    expect(summary.optionMix.good).toEqual({ count: 1, share: 0.25 })
    expect(summary.optionMix.better).toEqual({ count: 1, share: 0.25 })
    expect(summary.optionMix.best).toEqual({ count: 1, share: 0.25 })
    expect(summary.optionMix.other).toEqual({ count: 1, share: 0.25 })
    expect(summary.optionMix.targets).toEqual({ good: 0.15, better: 0.74, best: 0.11 })
    const shares = ['good', 'better', 'best', 'other'] as const
    expect(shares.reduce((s, key) => s + (summary.optionMix[key].share ?? 0), 0)).toBe(1)
  })

  it('has no mix when nothing was approved', () => {
    const summary = summarize([fact({ id: 'open' })])
    expect(summary.averageTicket).toBeNull()
    expect(summary.totalSold).toBe(0)
    expect(summary.optionMix.better.share).toBeNull()
    expect(summary.optionMix.better.count).toBe(0)
  })
})

describe('stored quote rows', () => {
  it('uses the first send event, skips drafts, and reads the approval total', () => {
    const facts = factsFromStoredQuotes(
      [
        {
          id: 'q1',
          status: 'approved',
          deleted: false,
          data: {
            createdAt: '2026-12-01T00:00:00.000Z',
            lastSentAt: '2026-12-20T00:00:00.000Z',
            approval: { at: '2026-12-05T00:00:00.000Z', optionId: 'b', total: '250.5', signature: 'data:image/png;base64,HUGE' },
            options: [{ id: 'b', tier: 'Better', items: [{ name: 'Spring', price: 1, cost: 99 }] }],
          },
        },
        { id: 'draft', status: 'draft', data: { lastSentAt: '2026-12-01T00:00:00.000Z', approval: { total: 1, at: '2026-12-01T00:00:00.000Z', optionId: 'b' } } },
        { id: 'deleted', status: 'sent', deleted: true, data: { lastSentAt: '2026-12-01T00:00:00.000Z' } },
        { id: 'reopened', status: 'sent', data: { lastSentAt: '2026-12-03T00:00:00.000Z', declinedAt: null } },
      ],
      [
        { quote_id: 'q1', type: 'emailed', at: '2026-12-04T00:00:00.000Z' },
        { quote_id: 'q1', type: 'sent', at: '2026-11-15T00:00:00.000Z' },
        { quote_id: 'q1', type: 'viewed', at: '2026-10-01T00:00:00.000Z' },
        { quote_id: 'other-company', type: 'sent', at: '2026-12-01T00:00:00.000Z' },
      ],
      [{ quote_id: 'q1', expires_at: '2027-01-01T00:00:00.000Z' }],
    )
    expect(facts.map((q) => q.id)).toEqual(['q1', 'reopened'])
    expect(facts[0]).toMatchObject({
      firstSentAt: '2026-11-15T00:00:00.000Z',
      lastSentAt: '2026-12-20T00:00:00.000Z',
      approvalTotal: 250.5,
      optionId: 'b',
      options: [{ id: 'b', tier: 'Better' }],
      linkExpiresAt: '2027-01-01T00:00:00.000Z',
    })
    expect(JSON.stringify(facts[0])).not.toContain('HUGE')
    expect(JSON.stringify(facts[0])).not.toContain('cost')
    expect(facts[1]?.declinedAt).toBe('')
  })

  it('coerces function rows and drops junk', () => {
    expect(toReportFacts([
      { id: 'q', status: 'approved', approval_total: '80', options: [{ id: 'g', tier: 'Good' }], declined_at: '' },
      { status: 'sent' },
      null,
    ])).toEqual([
      expect.objectContaining({ id: 'q', approvalTotal: 80, declinedAt: '', options: [{ id: 'g', tier: 'Good' }] }),
    ])
    expect(validDaysOf({ validDays: 45 })).toBe(45)
    expect(validDaysOf({})).toBe(30)
    expect(validDaysOf({ validDays: 0 })).toBe(30)
  })
})

describe('tech route gate', () => {
  it('sends techs home and leaves the office on the page', () => {
    expect(techReportsRedirect('/reports', 'tech')).toBe('/')
    expect(techReportsRedirect('/reports?month=2026-12', 'tech')).toBe('/')
    expect(techReportsRedirect('/reports/extra', 'tech')).toBe('/')
    expect(techReportsRedirect('/reports', 'owner')).toBeNull()
    expect(techReportsRedirect('/reports', 'admin')).toBeNull()
    expect(techReportsRedirect('/quotes', 'tech')).toBeNull()
  })
})

describe('report sql', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20261216020000_owner_reports.sql', import.meta.url), 'utf8')

  it('is a security invoker read scoped to one company and closed to anon', () => {
    expect(sql).toMatch(/security invoker/i)
    expect(sql).not.toMatch(/security definer/i)
    expect(sql).toContain('q.org_id = p_org')
    expect(sql).toContain('q.deleted = false')
    expect(sql).toContain("q.status is distinct from 'draft'")
    expect(sql).toContain("e.type in ('sent', 'emailed')")
    expect(sql).toContain("current_user in ('authenticated', 'anon')")
    expect(sql).toContain('public.my_role(p_org)')
    expect(sql).toMatch(/revoke all on function public\.report_quote_facts\(uuid\) from public, anon/i)
    expect(sql).not.toMatch(/grant execute on function public\.report_quote_facts\(uuid\) to anon/i)
  })
})
