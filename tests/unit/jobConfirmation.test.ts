import { afterEach, expect, it, vi } from 'vitest'
import { confirmationLabel } from '../../app/utils/jobs'

afterEach(() => vi.unstubAllGlobals())

async function runConfirm(data: Record<string, unknown>) {
  const query = { select: () => query, eq: () => query, maybeSingle: () => ({ data: { data } }) }
  const sendEmail = vi.fn(async () => ({ delivery: 'sent' }))
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('readBody', () => ({ orgId: 'qa', jobId: 'job' }))
  vi.stubGlobal('isUuid', () => true)
  vi.stubGlobal('caller', () => ({ user: { id: 'owner' } }))
  vi.stubGlobal('adminClient', () => ({ from: () => query }))
  vi.stubGlobal('getOrg', () => ({ business: 'QA Sandbox', qaSandbox: true, settings: {} }))
  vi.stubGlobal('isEmail', Boolean)
  vi.stubGlobal('esc', String)
  vi.stubGlobal('emailLayout', (o: { body: string }) => o.body)
  vi.stubGlobal('sendEmail', sendEmail)
  const { default: confirm } = await import('../../server/api/jobs/confirm.post')
  await confirm({} as never)
  return (sendEmail.mock.calls[0] as unknown as [{ text: string, html: string }])[0]
}

it('includes the technician in text and HTML when assigned', async () => {
  const mail = await runConfirm({ customer: { email: 'c@example.com' }, scheduledDate: '2026-12-15', assigneeName: ' Sam Tech ' })
  expect(mail.text).toContain('Technician: Sam Tech')
  expect(mail.html).toContain('Technician')
  expect(mail.html).toContain('Sam Tech')
})

it('has no Technician row when unassigned', async () => {
  const mail = await runConfirm({ customer: { email: 'c@example.com' }, scheduledDate: '2026-12-15', assigneeName: '  ' })
  expect(mail.text).not.toContain('Technician')
  expect(mail.html).not.toContain('Technician')
})

it.each([
  ['sent', 'Confirmation emailed'],
  ['redirected', 'Confirmation redirected (test)'],
  ['skipped', 'Confirmation skipped'],
  ['missing', 'Confirmation skipped'],
] as const)('records the confirmation outcome for %s', async (delivery, label) => {
  const email = delivery === 'missing' ? '' : 'customer@example.com'
  const data = { customer: { email }, scheduledDate: '2026-12-15' }
  const query = {
    select: () => query, eq: () => query,
    maybeSingle: () => ({ data: { data } }),
  }
  const sendEmail = vi.fn(async () => ({ delivery }))
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('readBody', () => ({ orgId: 'qa', jobId: 'job' }))
  vi.stubGlobal('isUuid', () => true)
  vi.stubGlobal('caller', () => ({ user: { id: 'owner' } }))
  vi.stubGlobal('adminClient', () => ({ from: () => query }))
  vi.stubGlobal('getOrg', () => ({ business: 'QA Sandbox', qaSandbox: true, settings: {} }))
  vi.stubGlobal('isEmail', Boolean)
  vi.stubGlobal('esc', String)
  vi.stubGlobal('emailLayout', String)
  vi.stubGlobal('sendEmail', sendEmail)

  const { default: confirm } = await import('../../server/api/jobs/confirm.post')
  const result = await confirm({} as never)
  expect(confirmationLabel(result)).toBe(label)
  if (delivery === 'missing') {
    expect(sendEmail).not.toHaveBeenCalled()
    expect(result).toEqual({ status: 'skipped', reason: 'No customer email' })
  } else if (delivery === 'skipped') {
    expect(result).toEqual({ status: 'skipped', reason: 'QA Sandbox has no email redirect configured' })
  } else {
    expect(result).toEqual({ status: delivery, to: email })
  }
})
