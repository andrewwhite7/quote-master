import { describe, expect, it } from 'vitest'
import type { FollowUpQuote, FollowUpViewer } from '../../app/utils/quoteFollowUp'
import {
  FOLLOW_UP_AFTER_MS,
  applyFollowUp,
  followUpBucket,
  followUpDueMs,
  listFollowUps,
  needsFollowUp,
  quoteFollowUpEnabled,
  quoteNeedsResend,
  recordFollowUpEmail,
  snoozeUntilIso,
  stampQuoteContentEdit,
  withSentStamp,
} from '../../app/utils/quoteFollowUp'
import { merge3 } from '../../app/utils/merge3'

const NOW = Date.parse('2026-12-16T15:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const org = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const tech = '33333333-3333-4333-8333-333333333333'

const owner: FollowUpViewer = { orgId: org, role: 'owner', userId: 'owner-1', companyQuotes: true }
const techAll: FollowUpViewer = { orgId: org, role: 'tech', userId: tech, companyQuotes: true }
const techOwn: FollowUpViewer = { orgId: org, role: 'tech', userId: tech, companyQuotes: false }

function quote(over: Partial<FollowUpQuote> = {}): FollowUpQuote {
  return {
    id: 'q1',
    orgId: org,
    status: 'sent',
    lastSentAt: new Date(NOW - 3 * DAY).toISOString(),
    ...over,
  }
}

describe('the 2-day line', () => {
  it('is due at exactly 48 hours and not one millisecond earlier', () => {
    const sent = new Date(NOW - FOLLOW_UP_AFTER_MS).toISOString()
    const onTime = quote({ lastSentAt: sent })
    expect(needsFollowUp(onTime, NOW)).toBe(true)
    expect(followUpDueMs(onTime)).toBe(NOW)
    const early = quote({ lastSentAt: new Date(NOW - FOLLOW_UP_AFTER_MS + 1).toISOString() })
    expect(needsFollowUp(early, NOW)).toBe(false)
  })

  it('uses updatedAt only when a sent quote has no lastSentAt', () => {
    expect(needsFollowUp(quote({ lastSentAt: null, updatedAt: new Date(NOW - 3 * DAY).toISOString() }), NOW)).toBe(true)
    expect(needsFollowUp(quote({ lastSentAt: 'not-a-date', updatedAt: new Date(NOW - 3 * DAY).toISOString() }), NOW)).toBe(true)
    expect(needsFollowUp(quote({ status: 'draft', lastSentAt: null, updatedAt: new Date(NOW - 10 * DAY).toISOString() }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ lastSentAt: undefined, updatedAt: undefined }), NOW)).toBe(false)
  })

  it('skips drafts, approvals, declines, and lost quotes', () => {
    expect(needsFollowUp(quote({ status: 'draft' }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ status: 'approved' }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ status: 'declined' }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ approval: { optionId: 'a', at: '2026-12-01T00:00:00.000Z' } }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ declinedAt: '2026-12-10T00:00:00.000Z' }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ lostAt: new Date(NOW - DAY).toISOString() }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ approval: null, declinedAt: null, lostAt: null }), NOW)).toBe(true)
    expect(needsFollowUp(quote({ lostAt: 'nope' }), NOW)).toBe(true)
  })

  it('hides a follow-up for another 2 days, then brings it back', () => {
    const followed = quote({ followedUpAt: new Date(NOW - FOLLOW_UP_AFTER_MS + 1).toISOString() })
    expect(needsFollowUp(followed, NOW)).toBe(false)
    const dueAgain = quote({ followedUpAt: new Date(NOW - FOLLOW_UP_AFTER_MS).toISOString() })
    expect(needsFollowUp(dueAgain, NOW)).toBe(true)
  })

  it('snooze holds the quote until that instant, then the 2-day rule applies again', () => {
    const later = new Date(NOW + DAY).toISOString()
    expect(needsFollowUp(quote({ snoozeUntil: later }), NOW)).toBe(false)
    expect(needsFollowUp(quote({ snoozeUntil: new Date(NOW).toISOString() }), NOW)).toBe(true)
    const recent = quote({
      lastSentAt: new Date(NOW - DAY).toISOString(),
      snoozeUntil: new Date(NOW - DAY).toISOString(),
    })
    expect(needsFollowUp(recent, NOW)).toBe(false)
  })
})

describe('opened versus never opened', () => {
  it('treats a view count or a last-viewed time as opened, and anything else as never', () => {
    expect(followUpBucket({ views: 2, lastViewed: '2026-12-14T00:00:00.000Z' })).toBe('opened')
    expect(followUpBucket({ views: 1, lastViewed: null })).toBe('opened')
    expect(followUpBucket({ views: 0, lastViewed: '2026-12-14T00:00:00.000Z' })).toBe('opened')
    expect(followUpBucket({ views: 0, lastViewed: null })).toBe('never')
    expect(followUpBucket(undefined)).toBe('never')
    expect(followUpBucket({ views: Number.NaN, lastViewed: '  ' })).toBe('never')
    expect(followUpBucket({ views: -1 })).toBe('never')
  })

  it('splits a company list and puts the oldest send first in each group', () => {
    const openedOld = quote({ id: 'old', lastSentAt: new Date(NOW - 10 * DAY).toISOString() })
    const openedNew = quote({ id: 'new', lastSentAt: new Date(NOW - 4 * DAY).toISOString() })
    const never = quote({ id: 'quiet', lastSentAt: new Date(NOW - 5 * DAY).toISOString() })
    const fresh = quote({ id: 'fresh', lastSentAt: new Date(NOW - DAY).toISOString() })
    const views = (q: FollowUpQuote) => q.id === 'quiet' || q.id === 'fresh' ? { views: 0, lastViewed: null } : { views: 3, lastViewed: openedOld.lastSentAt }
    const groups = listFollowUps([fresh, openedNew, never, openedOld], views, NOW, owner, true)
    expect(groups.opened.map((q) => q.id)).toEqual(['old', 'new'])
    expect(groups.never.map((q) => q.id)).toEqual(['quiet'])
  })
})

describe('company isolation and who can see the list', () => {
  const overdue = quote()
  const foreign = quote({ id: 'other-co', orgId: other, authorId: tech })
  const mine = quote({ id: 'mine', authorId: tech })
  const theirs = quote({ id: 'theirs', authorId: 'someone-else' })
  const unowned = quote({ id: 'unowned', authorId: null })
  const rows = [overdue, foreign, mine, theirs, unowned]
  const views = () => ({ views: 1, lastViewed: '2026-12-14T00:00:00.000Z' })

  it('drops another company’s quote even when it is overdue and opened', () => {
    const ids = listFollowUps(rows, views, NOW, owner, true)
    expect([...ids.opened, ...ids.never].map((q) => q.id)).not.toContain('other-co')
    expect(ids.opened.map((q) => q.id).sort()).toEqual(['mine', 'q1', 'theirs', 'unowned'])
  })

  it('techs see the company list when quote visibility already includes every quote', () => {
    expect(listFollowUps(rows, views, NOW, techAll, true).opened.map((q) => q.id).sort()).toEqual(['mine', 'q1', 'theirs', 'unowned'])
  })

  it('techs see only their own quotes when company-wide quote visibility is off', () => {
    expect(listFollowUps(rows, views, NOW, techOwn, true).opened.map((q) => q.id)).toEqual(['mine'])
    expect(listFollowUps(rows, views, NOW, { ...owner, companyQuotes: false }, true).opened.map((q) => q.id).sort()).toEqual(['mine', 'q1', 'theirs', 'unowned'])
  })

  it('the settings switch hides the list, and a missing switch is on', () => {
    expect(quoteFollowUpEnabled(undefined)).toBe(true)
    expect(quoteFollowUpEnabled({})).toBe(true)
    expect(quoteFollowUpEnabled({ quoteFollowUp: true })).toBe(true)
    expect(quoteFollowUpEnabled({ quoteFollowUp: false })).toBe(false)
    expect(listFollowUps(rows, views, NOW, owner, false)).toEqual({ opened: [], never: [] })
    expect(listFollowUps(null, views, NOW, owner, true)).toEqual({ opened: [], never: [] })
    expect(listFollowUps([null, undefined, quote({ id: '' })], views, NOW, owner, true)).toEqual({ opened: [], never: [] })
  })
})

describe('marks', () => {
  it('records a follow-up date, snoozes only for 3 or 7 days, and marks lost without changing status', () => {
    const q = quote()
    expect(applyFollowUp(q, 'followed', NOW)).toBe(true)
    expect(q.followedUpAt).toBe(new Date(NOW).toISOString())
    expect(q.snoozeUntil).toBeNull()
    expect(q.lostAt).toBeNull()
    expect(needsFollowUp(q, NOW)).toBe(false)
    expect(needsFollowUp(q, NOW + FOLLOW_UP_AFTER_MS)).toBe(true)

    const snoozed = quote()
    expect(applyFollowUp(snoozed, 'snooze', NOW, 1)).toBe(false)
    expect(snoozed.snoozeUntil).toBeUndefined()
    expect(snoozeUntilIso(NOW, 14)).toBeNull()
    expect(applyFollowUp(snoozed, 'snooze', NOW, 7)).toBe(true)
    expect(snoozed.snoozeUntil).toBe(new Date(NOW + 7 * DAY).toISOString())
    expect(snoozed.status).toBe('sent')

    const lost = quote()
    expect(applyFollowUp(lost, 'lost', NOW)).toBe(true)
    expect(lost.status).toBe('sent')
    expect(needsFollowUp(lost, NOW + 30 * DAY)).toBe(false)
  })

  it('a new send clears a hold and keeps the follow-up date; the follow-up email restarts the clock', () => {
    const stamped = withSentStamp({
      status: 'sent',
      followedUpAt: '2026-12-01T00:00:00.000Z',
      snoozeUntil: '2026-12-20T00:00:00.000Z',
      lostAt: '2026-12-02T00:00:00.000Z',
      note: 'keep me',
    }, '2026-12-16T15:00:00.000Z')
    expect(stamped).toMatchObject({
      status: 'sent',
      lastSentAt: '2026-12-16T15:00:00.000Z',
      followedUpAt: '2026-12-01T00:00:00.000Z',
      snoozeUntil: null,
      lostAt: null,
      note: 'keep me',
    })

    const q = quote({ snoozeUntil: '2026-12-20T00:00:00.000Z', lostAt: '2026-12-02T00:00:00.000Z' })
    recordFollowUpEmail(q, NOW)
    expect(q.lastSentAt).toBe(new Date(NOW).toISOString())
    expect(q.followedUpAt).toBe(q.lastSentAt)
    expect(q.snoozeUntil).toBeNull()
    expect(q.lostAt).toBeNull()
    expect(needsFollowUp(q, NOW)).toBe(false)
    const approved = quote({ status: 'approved' })
    recordFollowUpEmail(approved, NOW)
    expect(approved.status).toBe('approved')
    expect(approved.followedUpAt).toBeUndefined()
  })

  it('a follow-up mark does not ask for a resend, and a content edit does', () => {
    const sent = new Date(NOW - 3 * DAY).toISOString()
    const followed = quote({ lastSentAt: sent, updatedAt: sent })
    const snoozed = quote({ lastSentAt: sent, updatedAt: sent })
    const lost = quote({ lastSentAt: sent, updatedAt: sent })
    expect(applyFollowUp(followed, 'followed', NOW)).toBe(true)
    expect(applyFollowUp(snoozed, 'snooze', NOW, 3)).toBe(true)
    expect(applyFollowUp(lost, 'lost', NOW)).toBe(true)
    for (const q of [followed, snoozed, lost]) {
      expect(q.updatedAt).toBe(sent)
      expect(quoteNeedsResend(q)).toBe(false)
    }
    stampQuoteContentEdit(followed, NOW)
    expect(quoteNeedsResend(followed)).toBe(true)
    expect(followed.followedUpAt).toBe(new Date(NOW).toISOString())

    const base = { id: 'q', status: 'sent', lastSentAt: sent, updatedAt: sent, note: '', followedUpAt: null as string | null }
    const marked = { ...base, followedUpAt: new Date(NOW).toISOString() }
    const edited = { ...base, note: 'New scope', updatedAt: new Date(NOW).toISOString() }
    const merged = merge3(base, marked, edited) as typeof edited
    expect(merged.followedUpAt).toBe(marked.followedUpAt)
    expect(merged.note).toBe('New scope')
    expect(quoteNeedsResend(merged)).toBe(true)
    expect(quoteNeedsResend(marked)).toBe(false)
  })
})
