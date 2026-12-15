import { describe, expect, it } from 'vitest'
import {
  NATIVE_PLAN_GRACE_MS,
  planCheckFromQuery,
  planCheckFromRow,
  planScreenAfterCheck,
} from '../../app/utils/nativePlanStatus'

const NOW = Date.parse('2026-06-15T12:00:00.000Z')

describe('planCheckFromRow', () => {
  it('treats a missing row as inactive', () => {
    expect(planCheckFromRow(null, NOW)).toBe('inactive')
  })

  it('keeps comped, active, and trialing companies in the app', () => {
    expect(planCheckFromRow({ comped: true, status: 'canceled', past_due_since: null }, NOW)).toBe('active')
    expect(planCheckFromRow({ comped: false, status: 'active', past_due_since: null }, NOW)).toBe('active')
    expect(planCheckFromRow({ comped: false, status: 'trialing', past_due_since: null }, NOW)).toBe('active')
  })

  it('allows past_due only inside the grace window', () => {
    const inside = new Date(NOW - NATIVE_PLAN_GRACE_MS).toISOString()
    const outside = new Date(NOW - NATIVE_PLAN_GRACE_MS - 1).toISOString()
    expect(planCheckFromRow({ comped: false, status: 'past_due', past_due_since: inside }, NOW)).toBe('active')
    expect(planCheckFromRow({ comped: false, status: 'past_due', past_due_since: outside }, NOW)).toBe('inactive')
    expect(planCheckFromRow({ comped: false, status: 'past_due', past_due_since: null }, NOW)).toBe('inactive')
  })

  it('locks canceled, unpaid, and paused plans', () => {
    for (const status of ['canceled', 'unpaid', 'paused', 'incomplete', null]) {
      expect(planCheckFromRow({ comped: false, status, past_due_since: null }, NOW)).toBe('inactive')
    }
  })
})

describe('planCheckFromQuery', () => {
  it('does not treat a failed read as inactive', () => {
    expect(planCheckFromQuery(null, { code: 'PGRST205', message: 'company_billing' }, NOW).state).toBe('unknown')
    expect(planCheckFromQuery(null, { code: '42P01' }, NOW).state).toBe('unknown')
  })

  it('maps a successful empty read to inactive', () => {
    expect(planCheckFromQuery(null, null, NOW)).toEqual({ state: 'inactive' })
  })
})

describe('planScreenAfterCheck', () => {
  it('sends an active plan home', () => {
    expect(planScreenAfterCheck({ state: 'active' }, true)).toBe('home')
    expect(planScreenAfterCheck({ state: 'active' }, false)).toBe('home')
  })

  it('stays on an inactive plan', () => {
    expect(planScreenAfterCheck({ state: 'inactive' }, false)).toBe('inactive')
  })

  it('does not invent a lock when the first read fails, and keeps one that is already showing', () => {
    expect(planScreenAfterCheck({ state: 'unknown' }, false)).toBe('home')
    expect(planScreenAfterCheck({ state: 'unknown' }, true)).toBe('inactive')
  })
})

it('ends local access at the revocation trial deadline on native', () => {
  const row = { comped: false, status: null, past_due_since: null, comp_trial_end: new Date(NOW).toISOString() }
  expect(planCheckFromRow(row, NOW - 1)).toBe('active')
  expect(planCheckFromRow(row, NOW)).toBe('inactive')
})
