import { sendEmail } from '../../utils/email'

export default defineEventHandler(async (event) => {
  const { orgId } = await readBody(event)
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Invalid company' })
  const { role, user } = await caller(event, orgId)
  if (role !== 'owner' || !user.email) return { done: true }

  const db = adminClient()
  const { data, error } = await db.rpc('claim_owner_welcome', { p_org: orgId, p_user: user.id })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not check welcome status' })
  if (!data) {
    // Refused: already sent, not eligible, or rate-limited. Only the last one (and an
    // unfinished claim window) is worth retrying, so tell the client which it is.
    const { data: row } = await db.from('owner_welcomes')
      .select('sent_at, claimed_at, organizations(qa_sandbox)').eq('org_id', orgId).maybeSingle()
    const org = row?.organizations as { qa_sandbox?: boolean } | { qa_sandbox?: boolean }[] | null | undefined
    const qa = Array.isArray(org) ? org[0]?.qa_sandbox : org?.qa_sandbox
    const expired = !!row?.claimed_at && Date.parse(row.claimed_at) < Date.now() - 23 * 3600_000
    return { done: !row || !!row.sent_at || !!qa || expired }
  }

  // The claim checks the persisted QA flag, even if a redirect inbox is configured.
  try {
    await sendEmail({
      orgId, qaSandbox: false, platformFrom: true, idempotencyKey: `welcome/${orgId}`,
      fromName: 'SquatchFlow', replyTo: 'support@squatchflow.com', to: user.email,
      subject: 'Welcome to SquatchFlow',
      text: `Welcome to SquatchFlow! Your company is set up.

You have a 14-day free trial. After that, we’ll charge $99/month to your card on file.

1. Create your first quote: https://app.squatchflow.com/quotes?new=1
2. Connect Stripe to take payments: https://app.squatchflow.com/settings#stripe
3. Get the app: Open https://app.squatchflow.com on your phone and choose Add to Home Screen from your browser menu.

https://app.squatchflow.com`,
    })
  } catch (err) {
    console.error('[welcome] send failed', { orgId, err })
    // Leave sent_at unset and drop the claim so a later retry is not burned
    // by the 23-hour window. last_attempt_at still rate-limits to once a minute.
    const { error: resetError } = await db.from('owner_welcomes')
      .update({ claimed_at: null }).eq('org_id', orgId).is('sent_at', null)
    if (resetError) console.error('[welcome] Could not reset claim after send failure', { orgId })
    return { done: false }
  }
  const { error: saveError } = await db.from('owner_welcomes')
    .update({ sent_at: new Date().toISOString() }).eq('org_id', orgId)
  if (saveError) console.error('[welcome] Could not record delivery', { orgId })
  return { done: true }
})
