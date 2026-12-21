import { afterEach, expect, it, vi } from 'vitest'
import { sendEmail } from '../../server/utils/email'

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
