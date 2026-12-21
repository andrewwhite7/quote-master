import { afterEach, expect, it, vi } from 'vitest'
import { requestOwnerWelcome } from '../../app/utils/ownerWelcome'

const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

afterEach(() => {
  vi.restoreAllMocks()
})

it('POSTs the welcome for a newly finished company and treats done as success', async () => {
  const post = vi.fn().mockResolvedValue({ done: true })
  await expect(requestOwnerWelcome(orgId, 'token', post as never)).resolves.toEqual({ done: true })
  expect(post).toHaveBeenCalledWith('/api/onboarding/welcome', {
    method: 'POST',
    headers: { Authorization: 'Bearer token' },
    body: { orgId },
  })
})

it('retries when the server says the welcome is not finished', async () => {
  const post = vi.fn().mockResolvedValue({ done: false })
  await expect(requestOwnerWelcome(orgId, 'token', post as never)).resolves.toEqual({ done: false })
})

it('logs a failed welcome POST and asks the caller to retry', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const post = vi.fn().mockRejectedValue(new Error('network'))
  await expect(requestOwnerWelcome(orgId, 'token', post as never)).resolves.toEqual({ done: false })
  expect(error).toHaveBeenCalled()
  expect(String(error.mock.calls[0]?.[0])).toContain('[welcome] owner welcome request failed')
})

it('does not POST without a company or session', async () => {
  const post = vi.fn()
  await expect(requestOwnerWelcome('', 'token', post as never)).resolves.toEqual({ done: false })
  await expect(requestOwnerWelcome(orgId, '', post as never)).resolves.toEqual({ done: false })
  expect(post).not.toHaveBeenCalled()
})
