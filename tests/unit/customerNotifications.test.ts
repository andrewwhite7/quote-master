import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  isInQuietHours,
  parseNotificationPatch,
  quietHoursEndAt,
  readNotificationSettings,
  reviewUrlProblem,
  stripNotificationSettings,
} from '../../shared/utils/customerNotifications'
import { decideCustomerNotification, sendCustomerNotificationEmail } from '../../server/utils/customerNotifications'

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('notification setting defaults', () => {
  it('treats missing settings as automatic types off, quiet hours 21:00–08:00, Chicago, blank review URL', () => {
    expect(readNotificationSettings(undefined)).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    expect(readNotificationSettings({})).toMatchObject({
      notifyJobBooked: false,
      notifyDayBefore: false,
      notifyJobFinished: false,
      notifyTechJobReminders: true,
      quietHoursStart: '21:00',
      quietHoursEnd: '08:00',
      timeZone: 'America/Chicago',
      reviewUrl: '',
    })
  })

  it('falls back when timezone or review URL is invalid', () => {
    expect(readNotificationSettings({ timeZone: 'Not/AZone', reviewUrl: 'javascript:alert(1)' })).toMatchObject({
      timeZone: 'America/Chicago',
      reviewUrl: '',
    })
  })

  it('accepts a tech job reminder switch', () => {
    expect(parseNotificationPatch({ notifyTechJobReminders: false })).toEqual({ ok: true, patch: { notifyTechJobReminders: false } })
    expect(parseNotificationPatch({ notifyTechJobReminders: 'off' }).ok).toBe(false)
  })

  it('accepts http and https review URLs and rejects other schemes', () => {
    expect(reviewUrlProblem('')).toBeNull()
    expect(reviewUrlProblem('https://g.page/r/example/review')).toBeNull()
    expect(reviewUrlProblem('http://example.com/review')).toBeNull()
    expect(reviewUrlProblem('javascript:alert(1)')).toMatch(/http/)
    expect(parseNotificationPatch({ reviewUrl: 'ftp://example.com' }).ok).toBe(false)
  })

  it('strips notification keys so a tech copy cannot keep them', () => {
    expect(stripNotificationSettings({
      businessName: 'QA',
      notifyJobBooked: true,
      reviewUrl: 'https://example.com/review',
      timeZone: 'America/Chicago',
    })).toEqual({ businessName: 'QA' })
  })
})

describe('quiet hours', () => {
  const chicago = readNotificationSettings({})

  it('holds across midnight until 08:00 company time', () => {
    // 22:30 America/Chicago on 22 Dec 2026 is 04:30 UTC on 23 Dec (CST, UTC-6).
    const late = new Date('2026-12-23T04:30:00.000Z')
    expect(isInQuietHours(late, chicago)).toBe(true)
    const until = quietHoursEndAt(late, chicago)
    expect(until?.toISOString()).toBe('2026-12-23T14:00:00.000Z')

    const decision = decideCustomerNotification({
      settings: { notifyDayBefore: true },
      kind: 'day_before',
      at: late,
      qaSandbox: false,
      redirectTo: '',
    })
    expect(decision).toEqual({ action: 'hold', until: '2026-12-23T14:00:00.000Z', reason: 'quiet-hours' })
  })

  it('holds early morning until 08:00 the same local day, and sends at 08:00', () => {
    const dawn = new Date('2026-12-23T13:30:00.000Z') // 07:30 Chicago
    expect(isInQuietHours(dawn, chicago)).toBe(true)
    expect(quietHoursEndAt(dawn, chicago)?.toISOString()).toBe('2026-12-23T14:00:00.000Z')

    const open = new Date('2026-12-23T14:00:00.000Z') // 08:00 Chicago, exclusive end
    expect(isInQuietHours(open, chicago)).toBe(false)
    expect(decideCustomerNotification({
      settings: { notifyJobFinished: true },
      kind: 'job_finished',
      at: open,
      qaSandbox: false,
      redirectTo: '',
    })).toEqual({ action: 'send' })
  })

  it('treats 21:00 as inside quiet hours', () => {
    const start = new Date('2026-12-23T03:00:00.000Z') // 21:00 Chicago on 22 Dec
    expect(isInQuietHours(start, chicago)).toBe(true)
  })
})

describe('send gate', () => {
  it('skips when the company toggle is off', () => {
    expect(decideCustomerNotification({
      settings: {},
      kind: 'job_booked',
      at: new Date('2026-12-23T16:00:00.000Z'),
      qaSandbox: false,
      redirectTo: '',
    })).toEqual({ action: 'skip', reason: 'type-off' })
  })

  it('skips QA Sandbox when EMAIL_REDIRECT_TO is unset and never calls Resend', async () => {
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('EMAIL_REDIRECT_TO', '')
    vi.stubEnv('RESEND_API_KEY', 'test')
    const fetchMock = vi.fn(async () => Response.json({ id: 'mail-1' }))
    vi.stubGlobal('fetch', fetchMock)

    const decision = decideCustomerNotification({
      settings: { notifyJobFinished: true },
      kind: 'job_finished',
      at: new Date('2026-12-23T16:00:00.000Z'),
      qaSandbox: true,
    })
    expect(decision).toEqual({ action: 'skip', reason: 'qa-sandbox' })

    const sent = await sendCustomerNotificationEmail({
      orgId: ORG,
      qaSandbox: true,
      settings: { notifyJobFinished: true },
      kind: 'job_finished',
      at: new Date('2026-12-23T16:00:00.000Z'),
      to: 'customer@example.com',
      subject: 'Done',
      text: 'Done',
      fromName: 'QA Doors',
    })
    expect(sent).toEqual({ action: 'skip', reason: 'qa-sandbox' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('routes through sendEmail redirect and never addresses the real customer', async () => {
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('EMAIL_REDIRECT_TO', 'qa-inbox@example.com')
    vi.stubEnv('RESEND_API_KEY', 'test')
    const fetchMock = vi.fn(async () => Response.json({ id: 'mail-redirect' }))
    vi.stubGlobal('fetch', fetchMock)

    const sent = await sendCustomerNotificationEmail({
      orgId: ORG,
      qaSandbox: true,
      settings: { notifyDayBefore: true },
      kind: 'day_before',
      at: new Date('2026-12-23T16:00:00.000Z'),
      to: 'customer@example.com',
      subject: 'Reminder',
      text: 'See you tomorrow',
      fromName: 'QA Doors',
    })
    expect(sent).toMatchObject({ action: 'send', id: 'mail-redirect', delivery: 'redirected' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const mail = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))
    expect(mail.to).toEqual(['qa-inbox@example.com'])
    expect(mail.to).not.toContain('customer@example.com')
    expect(mail.subject).toContain('[TEST to customer@example.com]')
  })
})
