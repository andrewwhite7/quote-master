import type Stripe from 'stripe'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sendOwnerAlert } from '../../server/utils/ownerAlerts'
import { notifyOwnerPayment } from '../../server/utils/ownerPayment'

const claims = new Map<string, string>()
let sandbox = false
let history: unknown[]
const request = vi.fn()
vi.mock('../../server/utils/stripe', () => ({
  stripe: () => ({ invoices: { list: () => history } }),
}))
vi.mock('../../server/utils/team', () => ({
  adminClient: () => ({
    from: () => ({
      select() { return this },
      eq() { return this },
      maybeSingle: () => ({ data: { org_id: 'org' } }),
      single: () => ({ data: { name: 'Fixture', qa_sandbox: sandbox } }),
      insert({ channel }: { channel: string }) {
        if (claims.has(channel)) return { error: { code: '23505' } }
        claims.set(channel, 'pending')
        return {}
      },
      update({ outcome }: { outcome: string }) {
        return {
          match({ channel }: { channel: string }) {
            if (outcome !== 'pending') claims.set(channel, outcome)
            return { eq: () => ({ select: () => ({ data: claims.get(channel) === 'rejected' ? [{}] : [] }) }) }
          },
        }
      },
    }),
  }),
}))

const invoice = {
  id: 'in_first', customer: 'cus_fixture', status: 'paid', currency: 'usd', livemode: true,
  amount_paid: 1234, status_transitions: { paid_at: 10 },
  parent: { subscription_details: { subscription: 'sub_fixture' } },
}
function event(fields = {}, type = 'invoice.paid') {
  return { type, livemode: true, data: { object: { ...invoice, ...fields } } } as unknown as Stripe.Event
}
beforeEach(() => {
  sandbox = false
  claims.clear()
  history = [invoice]
  vi.stubGlobal('fetch', request.mockReset().mockResolvedValue({ ok: true }))
  vi.stubEnv('EMAIL_REDIRECT_TO', '')
  vi.stubEnv('OWNER_ALERTS_ENABLED', 'true')
  vi.stubEnv('OWNER_ALERT_SMS_ENABLED', 'false')
  for (const key of ['OWNER_ALERT_EMAIL', 'OWNER_ALERT_FROM', 'RESEND_API_KEY', 'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN', 'OWNER_ALERT_MOBILE', 'TWILIO_FROM_NUMBER']) vi.stubEnv(key, key)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('rejects checkout, test mode, Connect, unpaid, zero and standalone invoices', async () => {
  for (const evt of [event({}, 'checkout.session.completed'), event({}, 'invoice.payment_failed'),
    { ...event(), livemode: false }, { ...event(), account: 'acct_fixture' },
    event({ amount_paid: 0 }), event({ status: 'open' }), event({ parent: null })]) {
    expect(await notifyOwnerPayment(evt)).toBe('ignored')
  }
  expect(request).not.toHaveBeenCalled()
})

it('ignores renewals even before the first local claim', async () => {
  history.push({ ...invoice, id: 'in_old', parent: null, subscription: 'sub_old', status_transitions: { paid_at: 2 } })
  expect(await notifyOwnerPayment(event())).toBe('renewal')
  expect(request).not.toHaveBeenCalled()
})

it('sends once across concurrent events after a free trial', async () => {
  history.push({ ...invoice, id: 'trial', amount_paid: 0 })
  await Promise.all([notifyOwnerPayment(event()), notifyOwnerPayment(event())])
  expect(request).toHaveBeenCalledTimes(1)
  const mail = JSON.parse(request.mock.calls[0]![1].body)
  expect(mail.subject).toContain('First payment')
  expect(mail.text).toMatch(/Fixture paid USD\s12\.34/)
})

const signup = { kind: 'signup', email: 'fixture-owner' } as const
it('suppresses both alerts for QA, redirects and disabled environments', async () => {
  sandbox = true
  await sendOwnerAlert('org', signup)
  await notifyOwnerPayment(event())
  sandbox = false
  vi.stubEnv('EMAIL_REDIRECT_TO', 'redirect')
  await sendOwnerAlert('org', signup)
  vi.stubEnv('EMAIL_REDIRECT_TO', '')
  vi.stubEnv('OWNER_ALERTS_ENABLED', 'false')
  await notifyOwnerPayment(event())
  expect(request).not.toHaveBeenCalled()
})

it('emails the platform owner when a tech claims a job, once per job', async () => {
  await sendOwnerAlert('org', { kind: 'job_claim', jobId: 'job-1', techName: 'Sam' })
  expect(request).toHaveBeenCalledTimes(1)
  const mail = JSON.parse(request.mock.calls[0]![1].body)
  expect(mail.subject).toBe('Tech picked up a job')
  expect(mail.text).toBe('Fixture: Sam picked up an open job.')
  expect(mail.text).not.toMatch(/@/)
  expect(request.mock.calls[0]![1].headers['Idempotency-Key']).toBe('owner/org/job_claim/job-1/email')
})

it('does not email a job claim for a QA sandbox company', async () => {
  sandbox = true
  await sendOwnerAlert('org', { kind: 'job_claim', jobId: 'job-1', techName: 'Sam' })
  expect(request).not.toHaveBeenCalled()
})

it('keeps signup email accepted when Twilio refuses the message', async () => {
  vi.stubEnv('OWNER_ALERT_SMS_ENABLED', 'true')
  request.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, status: 400 })
  await expect(sendOwnerAlert('org', signup)).rejects.toThrow()
  await sendOwnerAlert('org', signup)
  expect(request).toHaveBeenCalledTimes(3)
  expect(JSON.parse(request.mock.calls[0]![1].body).text).toBe('Fixture started a 14-day trial. Owner: fixture-owner')
  expect(request.mock.calls[2]![0]).toContain('twilio.com')
})
