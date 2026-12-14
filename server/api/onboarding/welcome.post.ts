import { sendEmail } from '../../utils/email'

export default defineEventHandler(async (event) => {
  const { orgId } = await readBody(event)
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Invalid company' })
  const { role, user } = await caller(event, orgId)
  if (role !== 'owner' || !user.email) return

  const db = adminClient()
  const { data, error } = await db.rpc('claim_owner_welcome', { p_org: orgId, p_user: user.id })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not check welcome status' })
  if (!data) return

  // The claim checks the persisted QA flag, even if a redirect inbox is configured.
  await sendEmail({
    orgId, qaSandbox: false, platformWelcome: true,
    fromName: 'SquatchFlow', replyTo: 'support@squatchflow.com', to: user.email,
    subject: 'Welcome to SquatchFlow',
    text: `Welcome to SquatchFlow! Your company is set up.

You have a 14-day free trial. After that, we’ll charge $99/month to your card on file.

1. Create your first quote: https://app.squatchflow.com/quotes?new=1
2. Connect Stripe to take payments: https://app.squatchflow.com/settings#stripe
3. Get the app: Open https://app.squatchflow.com on your phone and choose Add to Home Screen from your browser menu.

https://app.squatchflow.com`,
  })
  const { error: saveError } = await db.from('owner_welcomes')
    .update({ sent_at: new Date().toISOString() }).eq('org_id', orgId)
  if (saveError) console.error('[welcome] Could not record delivery', { orgId })
})
