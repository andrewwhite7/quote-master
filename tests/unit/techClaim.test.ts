import { beforeEach, expect, it, vi } from 'vitest'
import { sendOwnerAlert } from '../../server/utils/ownerAlerts'
import { claimHttpError, notifyJobClaim } from '../../server/utils/techClaim'

vi.mock('../../server/utils/ownerAlerts', () => ({
  sendOwnerAlert: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(sendOwnerAlert).mockReset()
})

it('maps the off switch, a lost race, and a cross-company refusal', () => {
  expect(claimHttpError('claiming is off')).toEqual({ statusCode: 403, statusMessage: 'Open jobs are turned off' })
  expect(claimHttpError('Someone already grabbed this job')).toEqual({
    statusCode: 409,
    statusMessage: 'Someone already grabbed this job',
  })
  expect(claimHttpError('not authorized')).toEqual({
    statusCode: 403,
    statusMessage: 'You can’t claim jobs for that company',
  })
  expect(claimHttpError('not found')).toEqual({ statusCode: 404, statusMessage: 'That job is not open' })
  expect(claimHttpError('syntax error at or near')).toEqual({ statusCode: 400, statusMessage: 'Could not claim this job' })
})

it('does not fail the claim when the owner alert throws', async () => {
  vi.mocked(sendOwnerAlert).mockRejectedValue(new Error('Delivery failed'))
  await expect(notifyJobClaim('org', 'job-1', 'Sam')).resolves.toBeUndefined()
  expect(sendOwnerAlert).toHaveBeenCalledWith('org', { kind: 'job_claim', jobId: 'job-1', techName: 'Sam' })
})

it('still notifies when the tech has no display name', async () => {
  vi.mocked(sendOwnerAlert).mockResolvedValue(undefined)
  await notifyJobClaim('org', 'job-2', '  ')
  expect(sendOwnerAlert).toHaveBeenCalledWith('org', { kind: 'job_claim', jobId: 'job-2', techName: 'A tech' })
})
