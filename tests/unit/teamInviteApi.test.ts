import { afterEach, expect, it, vi } from 'vitest'
import { teamInviteEmail } from '../../server/utils/teamInvite'

const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const email = 'mike@example.com'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

function membersChain(existing: { role: string, active: boolean } | null, upsertError: { message: string } | null = null) {
  const chain: {
    select: ReturnType<typeof vi.fn>
    eq: ReturnType<typeof vi.fn>
    maybeSingle: ReturnType<typeof vi.fn>
    upsert: ReturnType<typeof vi.fn>
  } = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => ({ data: existing })),
    upsert: vi.fn(async () => ({ error: upsertError })),
  }
  return chain
}

async function setup(opts: {
  role?: 'owner' | 'admin'
  inviteRole?: 'admin' | 'tech'
  existing?: { role: string, active: boolean } | null
  send?: () => Promise<{ id: string, delivery: 'sent' | 'skipped' | 'redirected' }>
  getOrg?: () => Promise<{ business: string, qaSandbox: boolean }>
} = {}) {
  vi.resetModules()
  const members = membersChain(opts.existing ?? null)
  const createUser = vi.fn(async () => ({ data: { user: { id: userId } }, error: null }))
  const sendEmail = vi.fn(opts.send ?? (async () => ({ id: 'mail-1', delivery: 'sent' as const })))
  const getOrg = vi.fn(opts.getOrg ?? (async () => ({ business: 'North Ridge Doors', qaSandbox: false })))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})

  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('readBody', async () => ({ orgId, email, role: opts.inviteRole ?? 'tech', displayName: 'Mike Torres' }))
  vi.stubGlobal('isUuid', () => true)
  vi.stubGlobal('createError', (e: { statusCode: number, statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  vi.stubGlobal('requireManager', async () => ({ user: { id: 'owner' }, role: opts.role ?? 'owner' }))
  vi.stubGlobal('adminClient', () => ({
    auth: { admin: { createUser, listUsers: vi.fn() } },
    from: () => members,
  }))
  vi.stubGlobal('getOrg', getOrg)
  vi.stubGlobal('appOrigin', () => 'https://dev.squatchflow.com')
  vi.stubGlobal('sendEmail', sendEmail)
  vi.stubGlobal('teamInviteEmail', teamInviteEmail)

  const { default: invite } = await import('../../server/api/team/invite.post')
  const result = await invite({} as never).catch((e: unknown) => ({ error: e }))
  return { result, sendEmail, getOrg, members, error }
}

it('adds the member and sends a SquatchFlow invite with the company name and login URL', async () => {
  const { result, sendEmail, members } = await setup()
  expect(members.upsert).toHaveBeenCalled()
  expect(result).toEqual({ ok: true, userId, emailSent: true })
  expect(sendEmail).toHaveBeenCalledTimes(1)
  const mail = sendEmail.mock.calls[0]![0] as {
    to: string
    fromName: string
    platformWelcome: boolean
    subject: string
    text: string
    html: string
    orgId: string
    qaSandbox: boolean
  }
  expect(mail).toMatchObject({
    to: email,
    fromName: 'SquatchFlow',
    platformWelcome: true,
    orgId,
    qaSandbox: false,
    subject: "You've been added to North Ridge Doors on SquatchFlow",
  })
  expect(mail.text).toContain('North Ridge Doors')
  expect(mail.text).toContain('as a Tech')
  expect(mail.text).toContain('https://dev.squatchflow.com/login?email=mike%40example.com')
  expect(mail.html).toContain('https://dev.squatchflow.com/login?email=mike%40example.com')
  expect(mail.html).toContain('Sign in to SquatchFlow')
})

it('still adds the member when sending the invite email fails', async () => {
  const { result, sendEmail, members, error } = await setup({
    send: async () => { throw Object.assign(new Error('The email couldn’t be sent. Try again in a minute.'), { statusCode: 502 }) },
  })
  expect(members.upsert).toHaveBeenCalled()
  expect(sendEmail).toHaveBeenCalledTimes(1)
  expect(result).toEqual({ ok: true, userId, emailSent: false })
  expect(error.mock.calls.some((call) => String(call[0]).includes('[team-invite] send failed'))).toBe(true)
})

it('still adds the member when email is skipped or unconfigured', async () => {
  const skipped = await setup({ send: async () => ({ id: 'qa-sandbox-skipped', delivery: 'skipped' }) })
  expect(skipped.members.upsert).toHaveBeenCalled()
  expect(skipped.result).toEqual({ ok: true, userId, emailSent: false })

  const missing = await setup({
    send: async () => { throw Object.assign(new Error('Email isn’t set up on the server yet'), { statusCode: 500 }) },
  })
  expect(missing.members.upsert).toHaveBeenCalled()
  expect(missing.result).toEqual({ ok: true, userId, emailSent: false })
})

it('does not send an invite when the person is already on the team', async () => {
  const { result, sendEmail, members } = await setup({ existing: { role: 'tech', active: true } })
  expect(members.upsert).not.toHaveBeenCalled()
  expect(sendEmail).not.toHaveBeenCalled()
  expect(result).toMatchObject({ error: { statusCode: 409 } })
})
