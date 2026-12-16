import { sendOwnerAlert } from './ownerAlerts'

/** Map a claim_open_job failure onto a status the app can show. */
export function claimHttpError(message: string): { statusCode: number, statusMessage: string } {
  const text = message.toLowerCase()
  if (text.includes('already grabbed')) {
    return { statusCode: 409, statusMessage: 'Someone already grabbed this job' }
  }
  if (text.includes('claiming is off')) {
    return { statusCode: 403, statusMessage: 'Open jobs are turned off' }
  }
  if (text.includes('not authorized')) {
    return { statusCode: 403, statusMessage: 'You can’t claim jobs for that company' }
  }
  if (text.includes('not found') || text.includes('not open')) {
    return { statusCode: 404, statusMessage: 'That job is not open' }
  }
  return { statusCode: 400, statusMessage: 'Could not claim this job' }
}

/**
 * Tell the platform owner a tech picked up a job. Mail uses the existing
 * owner-alert path. A failure here must not undo the claim.
 */
export async function notifyJobClaim(orgId: string, jobId: string, techName: string) {
  const who = techName.replace(/\s+/g, ' ').trim() || 'A tech'
  try {
    await sendOwnerAlert(orgId, { kind: 'job_claim', jobId, techName: who })
  } catch (err) {
    console.warn('[owner-alert] job claim failed', orgId, err instanceof Error ? err.message : 'failed')
  }
}
