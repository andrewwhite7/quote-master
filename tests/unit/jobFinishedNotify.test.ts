import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REVIEW_BUTTON_LABEL,
  WARRANTY_BUTTON_LABEL,
  decideJobFinished,
  emptyFlushResult,
  isHistoricalJob,
  jobFinishedEmail,
  workItems,
  type JobFinishedFacts,
  type JobFinishedMailInput,
} from '../../server/utils/jobFinishedNotify'

const TRUESAFE_REVIEW = 'https://g.page/r/CUKhGHsgGj3yEAE/review'
const OPEN = new Date('2026-12-23T16:00:00.000Z') // 10:00 Chicago
const QUIET = new Date('2026-12-23T04:30:00.000Z') // 22:30 Chicago on 22 Dec

const finishedJob = {
  status: 'completed',
  customer: { name: 'Jane Doe', email: 'jane@example.com' },
  customerId: 'cust-1',
  description: 'Replace springs',
  items: [{ name: 'Torsion spring', qty: 2, price: 189, cost: 40, supplierName: 'Hidden Supply' }],
  assigneeName: 'Sam Tech',
  serviceAddress: '1 Main St',
}

const baseFacts = (o: Partial<JobFinishedFacts> = {}): JobFinishedFacts => ({
  jobFound: true,
  jobDeleted: false,
  job: finishedJob,
  settings: { notifyJobFinished: true, reviewUrl: 'https://example.com/review' },
  qaSandbox: false,
  at: OPEN,
  redirectTo: '',
  ...o,
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('decideJobFinished', () => {
  it('sends the first completion when the toggle is on and the customer has an email', () => {
    expect(decideJobFinished(baseFacts())).toEqual({ action: 'send' })
    expect(decideJobFinished(baseFacts({ job: { ...finishedJob, status: 'invoiced' } }))).toEqual({ action: 'send' })
    expect(decideJobFinished(baseFacts({ job: { ...finishedJob, status: 'paid' } }))).toEqual({ action: 'send' })
  })

  it('skips when the company job_finished toggle is off', () => {
    expect(decideJobFinished(baseFacts({ settings: { notifyJobFinished: false } }))).toEqual({ action: 'skip', reason: 'type-off' })
    expect(decideJobFinished(baseFacts({ settings: {} }))).toEqual({ action: 'skip', reason: 'type-off' })
  })

  it('skips when the customer has no email', () => {
    expect(decideJobFinished(baseFacts({ job: { ...finishedJob, customer: { name: 'Jane', email: '' } } }))).toEqual({ action: 'skip', reason: 'no-email' })
    expect(decideJobFinished(baseFacts({ job: { ...finishedJob, customer: { name: 'Jane', email: 'not-an-email' } } }))).toEqual({ action: 'skip', reason: 'no-email' })
  })

  it('skips imported historical jobs, deleted jobs, cancelled jobs, and unfinished jobs', () => {
    expect(isHistoricalJob({ historical: { source: 'hcp', externalId: '1' } })).toBe(true)
    expect(decideJobFinished(baseFacts({ job: { ...finishedJob, historical: { source: 'hcp' } } }))).toEqual({ action: 'skip', reason: 'historical' })
    expect(decideJobFinished(baseFacts({ jobDeleted: true }))).toEqual({ action: 'skip', reason: 'job-gone' })
    expect(decideJobFinished(baseFacts({ jobFound: false, job: null }))).toEqual({ action: 'skip', reason: 'job-gone' })
    expect(decideJobFinished(baseFacts({ job: { ...finishedJob, status: 'cancelled' } }))).toEqual({ action: 'skip', reason: 'cancelled' })
    expect(decideJobFinished(baseFacts({ job: { ...finishedJob, status: 'in_progress' } }))).toEqual({ action: 'skip', reason: 'not-finished' })
  })

  it('holds during quiet hours so a later flush can deliver', () => {
    expect(decideJobFinished(baseFacts({ at: QUIET }))).toEqual({
      action: 'hold', until: '2026-12-23T14:00:00.000Z', reason: 'quiet-hours',
    })
  })

  it('skips QA Sandbox when EMAIL_REDIRECT_TO is unset', () => {
    expect(decideJobFinished(baseFacts({ qaSandbox: true, redirectTo: '' }))).toEqual({ action: 'skip', reason: 'qa-sandbox' })
  })

  it('still sends for QA Sandbox when EMAIL_REDIRECT_TO is set so sendEmail can redirect', () => {
    expect(decideJobFinished(baseFacts({ qaSandbox: true, redirectTo: 'qa-inbox@example.com' }))).toEqual({ action: 'send' })
  })
})

describe('jobFinishedEmail', () => {
  const mailInput = (o: Partial<JobFinishedMailInput> = {}): JobFinishedMailInput => ({
    business: 'QA Doors',
    phone: '555-0100',
    customerName: 'Jane Doe',
    description: 'Replace springs',
    items: [{ name: 'Torsion spring', qty: 2 }],
    assigneeName: 'Sam Tech',
    serviceAddress: '1 Main St',
    ...o,
  })

  it('lists work and item names with no per-line prices and no supplier names', () => {
    const mail = jobFinishedEmail(mailInput())
    expect(mail.subject).toBe('Your visit from QA Doors is complete')
    expect(mail.text).toContain('Hi Jane,')
    expect(mail.text).toContain('Replace springs')
    expect(mail.text).toContain('Torsion spring × 2')
    expect(mail.html).toContain('Torsion spring')
    expect(mail.text).not.toMatch(/\$189|Hidden Supply|supplier/i)
    expect(mail.html).not.toMatch(/\$189|Hidden Supply|supplier/i)
    expect(mail.text).toContain('Technician: Sam Tech')
    expect(mail.html).toContain('Sam Tech')
  })

  it('includes a Pay button to /pay/<token> when Pay is allowed', () => {
    const mail = jobFinishedEmail(mailInput({
      invoice: {
        number: 1001,
        items: [{ name: 'Torsion spring', qty: 2 }],
        total: 378,
        paidTotal: 0,
        balance: 378,
        paid: false,
        deposit: null,
        payUrl: 'https://app.example.test/pay/tok_pay',
        canPay: true,
      },
    }))
    expect(mail.text).toContain('https://app.example.test/pay/tok_pay')
    expect(mail.html).toContain('https://app.example.test/pay/tok_pay')
    expect(mail.html).toContain('Pay $378')
    expect(mail.text).not.toMatch(/Torsion spring.*\$/)
  })

  it('omits Pay now when the job is completed with no invoice', () => {
    const mail = jobFinishedEmail(mailInput())
    expect(mail.text).not.toMatch(/\/pay\//)
    expect(mail.html).not.toMatch(/\/pay\//)
    expect(mail.html).not.toContain('Pay $')
    expect(mail.text).not.toContain('Pay online')
  })

  it('omits Pay now when Pay is not allowed, and still links View invoice', () => {
    const mail = jobFinishedEmail(mailInput({
      invoice: {
        number: 1001,
        items: [{ name: 'Torsion spring', qty: 2 }],
        total: 378,
        paidTotal: 0,
        balance: 378,
        paid: false,
        deposit: null,
        payUrl: 'https://app.example.test/pay/tok_pay',
        canPay: false,
      },
    }))
    expect(mail.html).toContain('View invoice')
    expect(mail.html).not.toContain('Pay $378')
    expect(mail.text).toContain('View invoice:')
    expect(mail.text).not.toContain('Pay online:')
  })

  it('includes the warranty portal button when a URL is present, and omits it otherwise', () => {
    const withWarranty = jobFinishedEmail(mailInput({ warrantyUrl: 'https://app.example.test/c/tok_portal' }))
    expect(withWarranty.html).toContain(WARRANTY_BUTTON_LABEL)
    expect(withWarranty.html).toContain('https://app.example.test/c/tok_portal')
    expect(withWarranty.text).toContain('View your warranty: https://app.example.test/c/tok_portal')

    const without = jobFinishedEmail(mailInput())
    expect(without.html).not.toContain(WARRANTY_BUTTON_LABEL)
    expect(without.text).not.toContain('/c/')
  })

  it('adds one direct Leave a Google review button when reviewUrl is set', () => {
    const mail = jobFinishedEmail(mailInput({ reviewUrl: 'https://example.com/review' }))
    expect(mail.html).toContain(REVIEW_BUTTON_LABEL)
    expect(mail.html).toContain('https://example.com/review')
    expect(mail.text).toContain(`${REVIEW_BUTTON_LABEL}: https://example.com/review`)
    expect(mail.html).not.toMatch(/if you were happy|star rating|discount|gift card/i)
    expect(mail.text).not.toMatch(/if you were happy|star rating|discount|gift card/i)
    const warrantyThenReview = jobFinishedEmail(mailInput({
      warrantyUrl: 'https://app.example.test/c/tok_portal',
      reviewUrl: 'https://example.com/review',
    }))
    expect(warrantyThenReview.html.indexOf(REVIEW_BUTTON_LABEL)).toBeGreaterThan(warrantyThenReview.html.indexOf(WARRANTY_BUTTON_LABEL))
  })

  it('omits the review button when reviewUrl is blank and never hard-codes TrueSafe’s URL', () => {
    const mail = jobFinishedEmail(mailInput({ reviewUrl: '' }))
    expect(mail.html).not.toContain(REVIEW_BUTTON_LABEL)
    expect(mail.text).not.toContain(REVIEW_BUTTON_LABEL)
    expect(mail.html).not.toContain(TRUESAFE_REVIEW)
    expect(mail.text).not.toContain(TRUESAFE_REVIEW)
    expect(mail.html).not.toContain('g.page/r/')
  })

  it('strips prices and supplier fields from work items', () => {
    expect(workItems([
      { name: 'Torsion spring', qty: 2, price: 189, cost: 40, supplierName: 'Hidden Supply' },
    ])).toEqual([{ name: 'Torsion spring', qty: 2 }])
  })
})

describe('flush result shape', () => {
  it('returns counts only, with no invoice totals or billing fields', () => {
    const result = emptyFlushResult()
    expect(Object.keys(result).sort()).toEqual(['failed', 'held', 'redirected', 'sent', 'skipped'])
    expect(JSON.stringify(result)).not.toMatch(/total|balance|invoice|payUrl|token/i)
  })
})

describe('send path uses the slice 1 gate', () => {
  it('QA Sandbox skip never calls Resend', async () => {
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('EMAIL_REDIRECT_TO', '')
    vi.stubEnv('RESEND_API_KEY', 'test')
    const fetchMock = vi.fn(async () => Response.json({ id: 'mail-1' }))
    vi.stubGlobal('fetch', fetchMock)
    const { sendCustomerNotificationEmail } = await import('../../server/utils/customerNotifications')
    const sent = await sendCustomerNotificationEmail({
      orgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      qaSandbox: true,
      settings: { notifyJobFinished: true },
      kind: 'job_finished',
      at: OPEN,
      to: 'jane@example.com',
      subject: 'Your visit from QA Doors is complete',
      text: 'Done',
      fromName: 'QA Doors',
    })
    expect(sent).toEqual({ action: 'skip', reason: 'qa-sandbox' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('EMAIL_REDIRECT_TO routes through sendEmail and never addresses the real customer', async () => {
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('EMAIL_REDIRECT_TO', 'qa-inbox@example.com')
    vi.stubEnv('RESEND_API_KEY', 'test')
    const fetchMock = vi.fn(async () => Response.json({ id: 'mail-redirect' }))
    vi.stubGlobal('fetch', fetchMock)
    const { sendCustomerNotificationEmail } = await import('../../server/utils/customerNotifications')
    const mail = jobFinishedEmail({
      business: 'QA Doors',
      customerName: 'Jane Doe',
      items: [{ name: 'Torsion spring', qty: 2 }],
      reviewUrl: 'https://example.com/review',
    })
    const sent = await sendCustomerNotificationEmail({
      orgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      qaSandbox: true,
      settings: { notifyJobFinished: true },
      kind: 'job_finished',
      at: OPEN,
      to: 'jane@example.com',
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      fromName: 'QA Doors',
    })
    expect(sent).toMatchObject({ action: 'send', delivery: 'redirected' })
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))
    expect(body.to).toEqual(['qa-inbox@example.com'])
    expect(body.to).not.toContain('jane@example.com')
    expect(body.subject).toContain('[TEST to jane@example.com]')
  })
})
