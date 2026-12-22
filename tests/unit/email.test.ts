import { afterEach, expect, it, vi } from 'vitest'
import { companyFrom, ownerAlertFrom, sendEmail, welcomeFrom } from '../../server/utils/email'

const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubResend() {
  vi.stubEnv('EMAIL_OUTBOX_DIR', '')
  vi.stubEnv('EMAIL_REDIRECT_TO', '')
  vi.stubEnv('RESEND_API_KEY', 'test')
  vi.stubEnv('WELCOME_EMAIL_FROM', 'hello@squatchflow.com')
  const fetchMock = vi.fn(async () => Response.json({ id: 'mail-1' }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

it('sends platform mail from SquatchFlow without an idempotency key unless one is passed', async () => {
  const fetchMock = stubResend()
  await sendEmail({
    orgId, qaSandbox: false, platformFrom: true, fromName: 'SquatchFlow',
    to: 'mike@example.com', subject: 'Invite', text: 'Hi',
  })
  await sendEmail({
    orgId, qaSandbox: false, platformFrom: true, fromName: 'SquatchFlow',
    to: 'pat@example.com', subject: 'Invite', text: 'Hi',
  })
  expect(fetchMock).toHaveBeenCalledTimes(2)
  for (const call of fetchMock.mock.calls) {
    const headers = call[1]?.headers as Record<string, string>
    const mail = JSON.parse(String(call[1]?.body))
    expect(mail.from).toBe('SquatchFlow <hello@squatchflow.com>')
    expect(headers).not.toHaveProperty('Idempotency-Key')
  }
})

it('sends the owner-welcome idempotency key only when the caller asks for it', async () => {
  const fetchMock = stubResend()
  await sendEmail({
    orgId, qaSandbox: false, platformFrom: true, idempotencyKey: `welcome/${orgId}`,
    fromName: 'SquatchFlow', to: 'owner@example.com', subject: 'Welcome to SquatchFlow', text: 'Hi',
  })
  const headers = fetchMock.mock.calls[0]![1]?.headers as Record<string, string>
  expect(headers['Idempotency-Key']).toBe(`welcome/${orgId}`)
  expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)).from).toBe('SquatchFlow <hello@squatchflow.com>')
})

it('sends company mail from the squatchflow.com default with the company display name and owner reply-to', async () => {
  const fetchMock = stubResend()
  vi.stubEnv('EMAIL_FROM_ADDRESS', '')
  await sendEmail({
    orgId, qaSandbox: false, fromName: 'QA Prod Pass 1222', replyTo: 'owner@example.com',
    to: 'cust@example.com', subject: 'Your quote', text: 'Hi',
  })
  const mail = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))
  expect(mail.from).toBe('QA Prod Pass 1222 <no-reply@squatchflow.com>')
  expect(mail.reply_to).toBe('owner@example.com')
  expect(mail.from).not.toContain('truesafegaragedoors')
})

it('uses EMAIL_FROM_ADDRESS when set and strips unsafe characters from the display name', () => {
  vi.stubEnv('EMAIL_FROM_ADDRESS', ' quotes@squatchflow.com ')
  expect(companyFrom('Bob "The <Door> Guy"')).toBe('Bob The Door Guy <quotes@squatchflow.com>')
  vi.stubEnv('EMAIL_FROM_ADDRESS', '')
  expect(companyFrom('   ')).toBe('SquatchFlow <no-reply@squatchflow.com>')
})

it('falls back to the squatchflow.com sender for welcome and owner alerts', () => {
  vi.stubEnv('EMAIL_FROM_ADDRESS', '')
  vi.stubEnv('WELCOME_EMAIL_FROM', '')
  vi.stubEnv('OWNER_ALERT_FROM', '')
  expect(welcomeFrom()).toBe('SquatchFlow <no-reply@squatchflow.com>')
  expect(ownerAlertFrom()).toBe('SquatchFlow <no-reply@squatchflow.com>')
  vi.stubEnv('OWNER_ALERT_FROM', 'Alerts <alerts@squatchflow.com>')
  expect(ownerAlertFrom()).toBe('Alerts <alerts@squatchflow.com>')
})
