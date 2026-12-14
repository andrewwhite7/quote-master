import { afterEach, expect, it, vi } from 'vitest'

const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const owner = { id: 'owner', email: 'owner@example.com' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function setup(role: string, eligible: boolean) {
  vi.stubEnv('EMAIL_OUTBOX_DIR', '')
  vi.stubEnv('EMAIL_REDIRECT_TO', '')
  vi.stubEnv('RESEND_API_KEY', 'test')
  const send = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ id: 'test' }))
  const rpc = vi.fn().mockResolvedValue({ data: eligible })
  const eq = vi.fn().mockResolvedValue({})
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('readBody', async () => ({ orgId, email: 'other@example.com' }))
  vi.stubGlobal('isUuid', () => true)
  vi.stubGlobal('caller', async () => ({ role, user: owner }))
  vi.stubGlobal('adminClient', () => ({ rpc, from: () => ({ update: () => ({ eq }) }) }))
  const { default: finish } = await import('../../server/api/onboarding/welcome.post')
  await finish({} as never)
  return { send, rpc, eq }
}

it('sends plain platform mail only to the authenticated owner', async () => {
  const { send, rpc, eq } = await setup('owner', true)
  expect(rpc).toHaveBeenCalledWith('claim_owner_welcome', { p_org: orgId, p_user: owner.id })
  expect(send).toHaveBeenCalledTimes(1)
  const request = send.mock.calls[0]![1]
  expect(request.headers).toMatchObject({ 'Idempotency-Key': `welcome/${orgId}` })
  const mail = JSON.parse(String(request.body))
  expect(mail).toMatchObject({
    from: 'SquatchFlow <hello@squatchflow.com>', reply_to: 'support@squatchflow.com',
    to: [owner.email], subject: 'Welcome to SquatchFlow',
  })
  for (const phrase of ['14-day free trial', '$99/month', 'card on file', '/quotes?new=1', '/settings#stripe', 'Add to Home Screen']) {
    expect(mail.text).toContain(phrase)
  }
  expect(eq).toHaveBeenCalledWith('org_id', orgId)
})

it('does not send for a refused claim or invited manager', async () => {
  expect((await setup('owner', false)).send).not.toHaveBeenCalled()
  const invited = await setup('admin', true)
  expect(invited.rpc).not.toHaveBeenCalled()
  expect(invited.send).not.toHaveBeenCalled()
})
