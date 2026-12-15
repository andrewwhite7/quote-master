import { afterEach, expect, it, vi } from 'vitest'

const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const owner = { id: 'owner', email: 'owner@example.com' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function setup(role: string, eligible: boolean, opts: { from?: string, resendStatus?: number, row?: unknown } = {}) {
  vi.stubEnv('WELCOME_EMAIL_FROM', opts.from ?? '')
  vi.stubEnv('EMAIL_OUTBOX_DIR', '')
  vi.stubEnv('EMAIL_REDIRECT_TO', '')
  vi.stubEnv('RESEND_API_KEY', 'test')
  const send = vi.fn(async (_url: string, _options: RequestInit) => opts.resendStatus
    ? new Response('{"message":"nope"}', { status: opts.resendStatus })
    : Response.json({ id: 'test' }))
  const rpc = vi.fn().mockResolvedValue({ data: eligible })
  const eq = vi.fn().mockResolvedValue({})
  const select = vi.fn(() => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.row ?? null }) }) }))
  const update = vi.fn(() => ({ eq }))
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('readBody', async () => ({ orgId, email: 'other@example.com' }))
  vi.stubGlobal('isUuid', () => true)
  vi.stubGlobal('caller', async () => ({ role, user: owner }))
  vi.stubGlobal('adminClient', () => ({ rpc, from: () => ({ update, select }) }))
  const { default: finish } = await import('../../server/api/onboarding/welcome.post')
  const result = await finish({} as never).catch((e: unknown) => ({ error: e }))
  return { send, rpc, eq, update, result }
}

it('sends plain platform mail only to the authenticated owner', async () => {
  const { send, rpc, eq } = await setup('owner', true)
  expect(rpc).toHaveBeenCalledWith('claim_owner_welcome', { p_org: orgId, p_user: owner.id })
  expect(send).toHaveBeenCalledTimes(1)
  const request = send.mock.calls[0]![1]
  expect(request.headers).toMatchObject({ 'Idempotency-Key': `welcome/${orgId}` })
  const mail = JSON.parse(String(request.body))
  expect(mail).toMatchObject({
    from: 'SquatchFlow <quotes@truesafegaragedoors.com>', reply_to: 'support@squatchflow.com',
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

it('uses WELCOME_EMAIL_FROM with the SquatchFlow display name when set', async () => {
  const { send } = await setup('owner', true, { from: 'hello@squatchflow.com' })
  expect(JSON.parse(String(send.mock.calls[0]![1].body)).from).toBe('SquatchFlow <hello@squatchflow.com>')
})

it('leaves sent_at unset when Resend refuses the send', async () => {
  const { send, update, result } = await setup('owner', true, { resendStatus: 403 })
  expect(send).toHaveBeenCalledTimes(1)
  expect(result).toHaveProperty('error')
  expect(update).not.toHaveBeenCalled()
})

it('reports whether a refused claim is finished or only rate-limited', async () => {
  const recent = new Date().toISOString()
  expect((await setup('owner', false, { row: { sent_at: recent, claimed_at: recent } })).result).toEqual({ done: true })
  expect((await setup('owner', false, { row: { sent_at: null, claimed_at: recent } })).result).toEqual({ done: false })
  expect((await setup('owner', false, { row: { sent_at: null, claimed_at: '2020-01-01T00:00:00Z' } })).result).toEqual({ done: true })
  expect((await setup('owner', false)).result).toEqual({ done: true })
})
