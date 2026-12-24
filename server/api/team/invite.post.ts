// Add someone to the team. Creates their account if they don't have one
// (sign-ups are otherwise closed), then they sign in with an email code.
// After a successful add, send a SquatchFlow invite email. Delivery is
// best-effort: a missing key, a skip, or a send failure still leaves the
// person on the team so the owner can text or share the sign-in link.
//
// Body: { orgId, email, role: 'admin' | 'tech', displayName? }
// → { ok: true, userId, emailSent }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, email?: string, role?: string, displayName?: string }>(event)
  const orgId = body?.orgId

  // Auth and office/owner role first. A Tech (or a caller who is not on this
  // team) always gets 403, even when the email or role in the body is invalid.
  let me: { role: string }
  if (isUuid(orgId)) {
    me = await requireManager(event, orgId)
  } else {
    await requireOffice(event, 'Only owners and admins can manage the team')
    throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  }

  const email = String(body?.email ?? '').trim().toLowerCase()
  const role = body?.role
  const displayName = String(body?.displayName ?? '').trim().slice(0, 80)

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw createError({ statusCode: 400, statusMessage: 'Enter a valid email' })
  if (role !== 'admin' && role !== 'tech') throw createError({ statusCode: 400, statusMessage: 'Role must be admin or tech' })

  // Only an owner can create other admins.
  if (role === 'admin' && me.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can add admins' })

  const db = adminClient()

  // Find or create the account.
  let userId: string | undefined
  const { data: created, error: createErr } = await db.auth.admin.createUser({ email, email_confirm: true })
  if (created?.user) userId = created.user.id
  else if (createErr && /already|registered|exists/i.test(createErr.message)) {
    for (let page = 1; !userId; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 })
      if (error) throw createError({ statusCode: 500, statusMessage: error.message })
      userId = data.users.find((u) => u.email?.toLowerCase() === email)?.id
      if (data.users.length < 200) break
    }
  } else if (createErr) throw createError({ statusCode: 500, statusMessage: createErr.message })
  if (!userId) throw createError({ statusCode: 500, statusMessage: 'Could not create the account' })

  const { data: existing } = await db.from('members').select('role, active').eq('org_id', orgId).eq('user_id', userId).maybeSingle()
  if (existing?.active) throw createError({ statusCode: 409, statusMessage: `${email} is already on the team` })
  if (existing?.role === 'owner') throw createError({ statusCode: 409, statusMessage: 'That person is the owner' })

  const { error } = await db.from('members').upsert({
    org_id: orgId, user_id: userId, role, email, active: true,
    ...(displayName ? { display_name: displayName } : {}),
  }, { onConflict: 'org_id,user_id' })
  if (error) throw createError({ statusCode: 500, statusMessage: error.message })

  let emailSent = false
  try {
    const org = await getOrg(orgId)
    const mail = teamInviteEmail({ company: org.business, role, email, origin: appOrigin(event), orgId })
    const mailed = await sendEmail({
      orgId,
      qaSandbox: org.qaSandbox,
      platformFrom: true,
      fromName: 'SquatchFlow',
      replyTo: 'support@squatchflow.com',
      to: email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    })
    emailSent = mailed.delivery === 'sent'
  } catch (err) {
    console.error('[team-invite] send failed', { orgId, err })
  }

  return { ok: true, userId, emailSent }
})
