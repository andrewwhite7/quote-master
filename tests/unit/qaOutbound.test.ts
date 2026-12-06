import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => ({
  qaSandbox: true as boolean | 'error',
  orgId: '',
}))

vi.mock('../../server/utils/team', () => ({
  adminClient: () => ({
    from: (table: string) => {
      if (table !== 'organizations') throw new Error(`unexpected table ${table}`)
      return {
        select: (columns: string) => {
          if (columns !== 'qa_sandbox') throw new Error(`unexpected columns ${columns}`)
          return {
            eq: (column: string, id: string) => ({
              maybeSingle: async () => {
                lookup.orgId = `${column}:${id}`
                if (lookup.qaSandbox === 'error') return { data: null, error: { message: 'db down' } }
                return { data: { qa_sandbox: lookup.qaSandbox }, error: null }
              },
            }),
          }
        },
      }
    },
  }),
}))

import { planOutboundEmail, sendEmail } from '../../server/utils/email'
import { qaSandboxChargeRefusal, stripeEnabled, stripeKeyMode, stripeTestMode } from '../../server/utils/stripe'

const ORG = '11111111-1111-4111-8111-111111111111'
const CUSTOMER = 'customer@example.com'
const REDIRECT = 'qa-inbox@example.com'

describe('QA sandbox email', () => {
  beforeEach(() => {
    lookup.qaSandbox = true
    lookup.orgId = ''
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('skips the customer when the company is a QA sandbox and EMAIL_REDIRECT_TO is unset', () => {
    expect(planOutboundEmail({
      to: [CUSTOMER, 'second@example.com'],
      subject: 'Invoice',
      qaSandbox: true,
      redirectTo: '   ',
    })).toEqual({ action: 'skip' })
  })

  it('redirects a QA sandbox company to EMAIL_REDIRECT_TO and does not keep the customer', () => {
    expect(planOutboundEmail({
      to: CUSTOMER,
      subject: 'Your quote',
      qaSandbox: true,
      redirectTo: `  ${REDIRECT}  `,
    })).toEqual({
      action: 'redirect',
      to: [REDIRECT],
      subject: `[TEST to ${CUSTOMER}] Your quote`,
    })
  })

  it('still sends for a real company, and still honors EMAIL_REDIRECT_TO there', () => {
    expect(planOutboundEmail({
      to: CUSTOMER,
      subject: 'Invoice',
      qaSandbox: false,
    })).toEqual({ action: 'send', to: CUSTOMER, subject: 'Invoice' })
    const redirected = planOutboundEmail({
      to: CUSTOMER,
      subject: 'x'.repeat(300),
      qaSandbox: false,
      redirectTo: REDIRECT,
    })
    expect(redirected.action).toBe('redirect')
    if (redirected.action === 'redirect') {
      expect(redirected.to).toEqual([REDIRECT])
      expect(redirected.subject.length).toBe(250)
      expect(redirected.subject.startsWith(`[TEST to ${CUSTOMER}] `)).toBe(true)
    }
  })

  it('does not call Resend for a QA sandbox company when EMAIL_REDIRECT_TO is unset', async () => {
    vi.stubEnv('EMAIL_REDIRECT_TO', '')
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('RESEND_API_KEY', '')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await sendEmail({
      to: CUSTOMER,
      subject: 'Invoice',
      html: '<p>Hi</p>',
      text: 'Hi',
      fromName: 'QA Sandbox',
      orgId: ORG,
    })
    expect(result).toEqual({ id: 'qa-sandbox-skipped', skipped: true })
    expect(lookup.orgId).toBe(`id:${ORG}`)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).toContain(CUSTOMER)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('sk_live')
  })

  it('posts a QA sandbox email only to EMAIL_REDIRECT_TO', async () => {
    vi.stubEnv('EMAIL_REDIRECT_TO', REDIRECT)
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('RESEND_API_KEY', 're_unit_test_not_a_real_key')
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'email_1' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await sendEmail({
      to: CUSTOMER,
      subject: 'Invoice',
      html: '<p>Hi</p>',
      text: 'Hi',
      fromName: 'QA Sandbox',
      orgId: ORG,
    })
    expect(result).toEqual({ id: 'email_1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    expect(body.to).toEqual([REDIRECT])
    expect(body.to).not.toContain(CUSTOMER)
    expect(body.subject).toBe(`[TEST to ${CUSTOMER}] Invoice`)
  })

  it('still posts to the customer when the company is not a QA sandbox', async () => {
    lookup.qaSandbox = false
    vi.stubEnv('EMAIL_REDIRECT_TO', '')
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('RESEND_API_KEY', 're_unit_test_not_a_real_key')
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'email_2' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await sendEmail({
      to: CUSTOMER,
      subject: 'Invoice',
      html: '<p>Hi</p>',
      text: 'Hi',
      fromName: 'True Safe',
      orgId: ORG,
    })
    expect(result).toEqual({ id: 'email_2' })
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    expect(body.to).toEqual([CUSTOMER])
  })

  it('does not call Resend when the company lookup fails', async () => {
    lookup.qaSandbox = 'error'
    vi.stubEnv('EMAIL_OUTBOX_DIR', '')
    vi.stubEnv('RESEND_API_KEY', 're_unit_test_not_a_real_key')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(sendEmail({
      to: CUSTOMER,
      subject: 'Invoice',
      html: '<p>Hi</p>',
      text: 'Hi',
      fromName: 'QA Sandbox',
      orgId: ORG,
    })).rejects.toMatchObject({ statusCode: 503 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('QA sandbox card payments', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('refuses a live secret key for a QA sandbox company and allows test keys', () => {
    const live = 'sk_live_unit_test'
    const restricted = 'rk_live_unit_test'
    const message = 'This QA company can’t take live card payments. Use a Stripe test key.'
    expect(qaSandboxChargeRefusal(true, `  ${live}  `)).toBe(message)
    expect(qaSandboxChargeRefusal(true, restricted)).toBe(message)
    expect(qaSandboxChargeRefusal(true, live)).not.toContain(live)
    expect(qaSandboxChargeRefusal(true, 'sk_test_unit_test')).toBeNull()
    expect(qaSandboxChargeRefusal(true, 'rk_test_unit_test')).toBeNull()
    expect(qaSandboxChargeRefusal(false, live)).toBeNull()
    expect(qaSandboxChargeRefusal(false, restricted)).toBeNull()
  })

  it('treats sk_ and rk_ test keys as test mode and live keys as live', () => {
    expect(stripeKeyMode('sk_test_e2e_local_only')).toBe('test')
    expect(stripeKeyMode('rk_test_unit_test')).toBe('test')
    expect(stripeKeyMode('sk_live_unit_test')).toBe('live')
    expect(stripeKeyMode('rk_live_unit_test')).toBe('live')
    expect(stripeKeyMode('not-a-key')).toBe('other')
    vi.stubEnv('STRIPE_SECRET_KEY', 'rk_test_unit_test')
    expect(stripeEnabled()).toBe(true)
    expect(stripeTestMode()).toBe(true)
    vi.stubEnv('STRIPE_SECRET_KEY', 'rk_live_unit_test')
    expect(stripeEnabled()).toBe(true)
    expect(stripeTestMode()).toBe(false)
  })
})
