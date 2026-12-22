import process from 'node:process'
import { ownerAlertFrom } from './email'
import { adminClient } from './team'

type Alert =
  | { kind: 'signup', email: string }
  | { kind: 'payment', amount: string, invoiceId: string }
  | { kind: 'job_claim', jobId: string, techName: string }

export function ownerAlertsEnabled() {
  return process.env.OWNER_ALERTS_ENABLED === 'true' && !process.env.EMAIL_REDIRECT_TO?.trim()
}

function transports(subject: string, text: string) {
  const env = process.env
  const to = env.OWNER_ALERT_EMAIL?.trim()
  const from = ownerAlertFrom()
  const key = env.RESEND_API_KEY?.trim()
  const sid = env.TWILIO_ACCOUNT_SID?.trim()
  const token = env.TWILIO_AUTH_TOKEN?.trim()
  const mobile = env.OWNER_ALERT_MOBILE?.trim()
  const sender = env.TWILIO_FROM_NUMBER?.trim()
  const sends: Partial<Record<'email' | 'sms', (id: string) => Promise<Response>>> = {}
  if (to && key) {
    sends.email = id => fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': id },
      body: JSON.stringify({ from, to, subject, text }),
    })
  }
  if (env.OWNER_ALERT_SMS_ENABLED === 'true' && sid && token && mobile && sender) {
    sends.sms = () => fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') },
      body: new URLSearchParams({ From: sender, To: mobile, Body: text }),
    })
  }
  return sends
}

export async function sendOwnerAlert(orgId: string, alert: Alert) {
  if (!ownerAlertsEnabled()) return
  const db = adminClient()
  const { data, error } = await db.from('organizations').select('name, qa_sandbox').eq('id', orgId).single()
  if (error) throw new Error('Owner alert company lookup failed')
  if (data?.qa_sandbox !== false) return
  const name = String(data.name).replace(/\s+/g, ' ').trim()
  const who = alert.kind === 'job_claim' ? (alert.techName.replace(/\s+/g, ' ').trim() || 'A tech') : ''
  const subject = alert.kind === 'signup'
    ? 'New signup'
    : alert.kind === 'payment'
      ? 'First payment received!'
      : 'Tech picked up a job'
  const text = alert.kind === 'signup'
    ? `${name} started a 14-day trial. Owner: ${alert.email}`
    : alert.kind === 'payment'
      ? `First payment! ${name} paid ${alert.amount} for their subscription.`
      : `${name}: ${who} picked up an open job.`
  const source = alert.kind === 'signup' ? orgId : alert.kind === 'payment' ? alert.invoiceId : alert.jobId
  const sends = transports(subject, text)
  if (!sends.email) console.warn('[owner-alert] email configuration incomplete')
  const results = await Promise.allSettled(Object.entries(sends).map(async ([channel, send]) => {
    const claim = { org_id: orgId, kind: alert.kind, channel, source_id: source }
    const table = () => db.from('owner_alerts')
    const { error } = await table().insert(claim)
    if (error?.code === '23505') {
      // Only retry an explicit refusal for the very same event. A timeout
      // may mean Twilio accepted the message, so never blindly resend it.
      const retry = await table().update({ outcome: 'pending' }).match(claim).eq('outcome', 'rejected').select('org_id')
      if (retry.error) throw new Error('Claim retry failed')
      if (!retry.data.length) return
    } else if (error) throw new Error('Claim failed')

    // One key per job so two claims are not collapsed into a single send.
    const idem = alert.kind === 'job_claim'
      ? `owner/${orgId}/job_claim/${alert.jobId}/${channel}`
      : `owner/${orgId}/${alert.kind}/${channel}`
    const response = await send(idem).catch(() => null)
    const outcome = response?.ok ? 'accepted' : response && response.status < 500 ? 'rejected' : 'unknown'
    const saved = await table().update({ outcome }).match(claim)
    if (saved.error || outcome !== 'accepted') {
      console.warn('[owner-alert]', orgId, alert.kind, channel, outcome, response?.status)
      throw new Error('Delivery failed')
    }
  }))
  if (results.some(result => result.status === 'rejected')) throw new Error('Owner alert incomplete')
}
