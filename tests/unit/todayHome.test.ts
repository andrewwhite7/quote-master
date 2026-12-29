import { describe, expect, it } from 'vitest'
import type { Invoice, Quote } from '../../app/utils/types'
import { attentionCards, invoicesForMoney, payableInvoices, quickActions, todayHero, unscheduledJobs, unscheduledNeedsLabel, waitingQuotes } from '../../app/utils/todayHome'

describe('todayHero', () => {
  it('leads owners with quotes waiting on the customer', () => {
    expect(todayHero({ revenue: true, waiting: 3, jobsToday: 4 })).toEqual({
      value: 3,
      label: 'Waiting on customer',
      detail: '3 quotes sent, still waiting',
      showCount: true,
    })
    expect(todayHero({ revenue: true, waiting: 128, jobsToday: 1 }).value).toBe(128)
    expect(todayHero({ revenue: true, waiting: 1, jobsToday: 1 }).detail).toBe('1 quote sent, still waiting')
  })
  it('falls back to today’s jobs when nothing is waiting', () => {
    expect(todayHero({ revenue: true, waiting: 0, jobsToday: 2 })).toEqual({
      value: 2,
      label: 'Jobs today',
      detail: 'Nothing waiting on a customer.',
      showCount: true,
    })
  })
  it('uses warmer words when the day is empty, not a giant zero', () => {
    expect(todayHero({ revenue: true, waiting: 0, jobsToday: 0 })).toEqual({
      value: 0,
      label: 'All clear',
      detail: 'Nothing is waiting, and the day is open.',
      showCount: false,
    })
    expect(todayHero({ revenue: false, waiting: 0, jobsToday: 0 })).toMatchObject({ label: 'All clear', showCount: false })
  })
  it('techs see their day’s count and the next window, never a price', () => {
    expect(todayHero({ revenue: false, waiting: 9, jobsToday: 2, nextWindow: '8–10 AM' })).toEqual({
      value: 2,
      label: 'Jobs today',
      detail: 'Next is 8:00 AM–10:00 AM',
      showCount: true,
    })
    expect(todayHero({ revenue: false, waiting: 0, jobsToday: 1, nextWindow: '  ' }).detail).toBe('Your list for today')
    expect(todayHero({ revenue: false, waiting: 0, jobsToday: 1, nextWindow: 4 }).detail).toBe('Your list for today')
  })
  it('treats a bad count as an empty day', () => {
    const hero = todayHero({ revenue: true, waiting: Number.NaN, jobsToday: -3 })
    expect(hero.value).toBe(0)
    expect(hero.showCount).toBe(false)
  })
})

describe('waitingQuotes and unscheduledJobs', () => {
  it('counts sent quotes and ignores records with no options or features', () => {
    const quotes = [
      { status: 'sent' },
      { status: 'sent', options: null, features: undefined },
      { status: 'draft', options: [{ features: ['x'] }] },
      { status: 'approved' },
      null,
      { options: [] },
    ]
    expect(waitingQuotes(quotes)).toBe(2)
    expect(waitingQuotes(null)).toBe(0)
    expect(waitingQuotes({ status: 'sent' })).toBe(0)
  })
  it('counts jobs that have no date and skips paid, cancelled, and junk', () => {
    const jobs = [
      { status: 'scheduled', scheduledDate: '' },
      { status: 'scheduled', scheduledDate: '2026-12-09' },
      { status: 'paid', scheduledDate: '' },
      { status: 'cancelled', scheduledDate: '' },
      { status: 'in_progress' },
      null,
      'nope',
    ]
    expect(unscheduledJobs(jobs).map((j) => j.status)).toEqual(['scheduled', 'in_progress'])
    expect(unscheduledJobs(undefined)).toEqual([])
  })
})

describe('invoices', () => {
  const inv = (o: Partial<Invoice>): Invoice => ({ id: 'i', total: 100, status: 'unpaid', payments: [], ...o }) as Invoice
  it('keeps real open invoices and skips a missing total instead of inventing one', () => {
    const rows = [
      inv({ id: 'open', total: 80 }),
      inv({ id: 'paid', total: 40, payments: [{ amount: 40, at: '2026-12-01T00:00:00.000Z', method: 'cash', by: 'u' }] }),
      { id: 'broken' },
      null,
      { total: '80', id: 'string-total' },
    ]
    expect(payableInvoices(rows).map((i) => i.id)).toEqual(['open'])
    expect(invoicesForMoney(rows).find((i) => i.id === 'broken')?.total).toBe(0)
    expect(invoicesForMoney([{ payments: 'nope', total: 10, id: 'p' }]).map((i) => i.payments)).toEqual([[]])
  })
})

describe('quickActions', () => {
  it('techs get quote and job only', () => {
    expect(quickActions({ manage: false, revenue: false }).map((a) => a.id)).toEqual(['quote', 'job'])
  })
  it('office gets payment and pricebook, and deep-links a single open invoice', () => {
    const one = quickActions({ manage: true, revenue: true, unpaidIds: ['inv 1'] })
    expect(one.map((a) => a.id)).toEqual(['quote', 'job', 'payment', 'pricebook'])
    expect(one.find((a) => a.id === 'payment')?.to).toBe('/invoices/inv%201?pay=1')
    expect(quickActions({ manage: true, revenue: true, unpaidIds: ['a', 'b'] }).find((a) => a.id === 'payment')?.to).toBe('/invoices')
    expect(quickActions({ manage: false, revenue: true, unpaidIds: null }).find((a) => a.id === 'payment')?.to).toBe('/invoices')
  })
})

describe('attentionCards', () => {
  it('shows a card only when something needs a decision', () => {
    expect(attentionCards({ office: true, unscheduled: 0, waiting: 0 })).toEqual([])
    expect(attentionCards({ office: false, unscheduled: 2, waiting: 3 })).toEqual([])
    const cards = attentionCards({ office: true, unscheduled: 1, waiting: 3 })
    expect(cards.map((c) => c.action)).toEqual(['Schedule', 'Follow up'])
    expect(cards[0]).toMatchObject({ title: '1 job needs scheduling', to: '/jobs?filter=unscheduled' })
    expect(cards[1]).toMatchObject({ title: '3 quotes waiting', to: '/quotes?status=sent' })
    expect(attentionCards({ office: false, unscheduled: 0, waiting: 4, needsFollowUp: 2 })).toEqual([
      {
        id: 'needs-follow-up',
        title: '2 quotes need follow-up',
        detail: 'Sent at least 2 days ago, still no answer.',
        action: 'Review',
        to: '/quotes?followUp=needs',
      },
    ])
    expect(attentionCards({ office: true, unscheduled: 1, waiting: 1, needsFollowUp: 1 }).map((c) => c.id)).toEqual(['schedule', 'follow-up', 'needs-follow-up'])
    expect(attentionCards({ office: true, unscheduled: 0, waiting: 0, tuneUps: 2 }).map((c) => c.id)).toEqual(['tune-up'])
    expect(attentionCards({ office: false, unscheduled: 0, waiting: 0, tuneUps: 2 })).toEqual([])
    expect(unscheduledNeedsLabel(14)).toBe('14 jobs need scheduling')
    expect(attentionCards({ office: true, unscheduled: 14, waiting: 0 })[0]?.title).toBe(unscheduledNeedsLabel(14))
  })
  it('does not read quote options', () => {
    const quote = { status: 'sent' } as Quote
    expect(waitingQuotes([quote])).toBe(1)
    expect('options' in quote).toBe(false)
  })
})
