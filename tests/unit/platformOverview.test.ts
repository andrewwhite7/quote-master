import type Stripe from 'stripe'
import { expect, it } from 'vitest'
import { companySummary, stripeSummary, StripeHistoryCapError } from '../../server/utils/platformOverview'

const now = new Date('2026-12-14T00:00:00Z')
it('counts rolling signups and distinguishes active, expired and converted trials', () => {
  const org = { name: 'Sandbox', members: [], created_at: '2026-12-13' }
  const trial = { status: null, comped: false, comp_trial_end: '2026-12-15', trial_end: null }
  const result = companySummary([
    { ...org, company_billing: trial },
    { ...org, company_billing: { ...trial, status: 'active' } },
    { ...org, created_at: '2026-12-01', company_billing: { ...trial, comp_trial_end: '2026-12-13' } },
    { ...org, created_at: '2026-10-01', company_billing: null },
  ], now.getTime())
  expect(result).toMatchObject({ total: 4, new7: 2, new30: 3, trials: 1, paying: 1 })
  expect(result.companies.map(c => c.trial)).toEqual(['Active', 'Ended', 'Ended', 'None'])
})

it('reads company_billing when PostgREST returns an array', () => {
  const org = { name: 'Sandbox', members: [{ email: 'owner@example.com' }], created_at: '2026-12-13' }
  const trial = { status: 'trialing' as const, comped: false, comp_trial_end: null, trial_end: '2026-12-20' }
  const result = companySummary([
    { ...org, company_billing: [trial] },
    { ...org, name: 'Empty', company_billing: [] },
  ], now.getTime())
  expect(result.companies[0]).toMatchObject({
    subscription: 'trialing', trial: 'Active', owners: ['owner@example.com'],
  })
  expect(result.companies[1]).toMatchObject({ subscription: 'None', trial: 'None' })
  expect(result.trials).toBe(1)
})

it('normalizes recurring prices, separates months and ignores unrelated and resolved failures', async () => {
  const subscription = {
    id: 'sub', metadata: { kind: 'company_subscription' }, status: 'active',
    items: { data: [{ price: { currency: 'usd', unit_amount: 12000, recurring: { interval: 'year', interval_count: 1 } }, quantity: 2 }] },
  }
  const paid = {
    parent: { subscription_details: { subscription: 'sub' } }, currency: 'usd',
    status: 'paid', amount_paid: 500, attempt_count: 2, status_transitions: { paid_at: now.getTime() / 1000 },
  }
  const invoices = [
    paid, { ...paid, status_transitions: { paid_at: 1 } }, { ...paid, parent: null },
    { ...paid, status: 'open', amount_remaining: 500 },
    { ...paid, status: 'open', amount_remaining: 500, attempt_count: 0 },
  ]
  const stripe = {
    subscriptions: { list: () => [subscription, { ...subscription, status: 'trialing', id: 'trial' }] },
    invoices: { list: ({ subscription: id }: { subscription?: string } = {}) => invoices.filter(invoice => {
      const sub = invoice.parent?.subscription_details?.subscription
      return sub === id
    }) },
  }
  expect(await stripeSummary(stripe as unknown as Stripe, now)).toEqual({
    failed: 1, amounts: [{ currency: 'usd', mrr: 2000, all: 1000, month: 500 }],
  })
})

it('withholds Stripe totals once the history cap is passed', async () => {
  const subscription = {
    id: 'sub', metadata: { kind: 'company_subscription' }, status: 'trialing', items: { data: [] },
  }
  const invoice = {
    parent: { subscription_details: { subscription: 'sub' } }, currency: 'usd',
    status: 'paid', amount_paid: 100, attempt_count: 1, amount_remaining: 0,
    status_transitions: { paid_at: 1 },
  }
  const stripe = {
    subscriptions: { list: () => [subscription] },
    invoices: { list: () => [invoice, invoice, invoice] },
  }
  await expect(stripeSummary(stripe as unknown as Stripe, now, 2)).rejects.toBeInstanceOf(StripeHistoryCapError)
})
