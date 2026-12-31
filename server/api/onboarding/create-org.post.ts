import { sendOwnerAlert } from '../../utils/ownerAlerts'
import { starterPack, starterSettings } from '../../../app/utils/starter'
import { normalizeTrade } from '../../../app/utils/trade'
import { NOT_ON_TEAM_MESSAGE, cleanCompanyName, isRemovedMember } from '../../utils/onboarding'

// Create the caller's company (self-serve signup). Idempotent: someone who is
// already on a team gets that company back and nothing new is created.
//
// The user id comes from the verified access token, never from the body, and no
// org id is accepted, so this can only create a company, never join one.
// Body: { name, phone?, email?, serviceArea?, starter?: boolean, trade?: 'garage_doors' | 'other' }
export default defineEventHandler(async (event) => {
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const db = adminClient()
  const { data: { user }, error: authErr } = await db.auth.getUser(token)
  if (authErr || !user) throw createError({ statusCode: 401, statusMessage: 'Your session expired. Sign in again.' })

  // A removed member (inactive rows only) must be re-added by an admin, not start a new company.
  // Cast through unknown: structurally matching the typed client against the minimal query shape is TS2589.
  if (await isRemovedMember(db as unknown as Parameters<typeof isRemovedMember>[0], user.id)) throw createError({ statusCode: 403, statusMessage: NOT_ON_TEAM_MESSAGE })

  const body = await readBody<{ name?: string, phone?: string, email?: string, serviceArea?: string, starter?: boolean, trade?: string }>(event)
  const name = cleanCompanyName(body?.name)
  if (!name) throw createError({ statusCode: 400, statusMessage: 'Enter your company name (up to 80 characters)' })
  const email = String(body?.email ?? user.email ?? '').trim().slice(0, 254)
  const phone = String(body?.phone ?? '').trim().slice(0, 40)
  const serviceArea = String(body?.serviceArea ?? '').trim().slice(0, 80)
  const withStarter = body?.starter !== false
  const trade = normalizeTrade(body?.trade)
  const pack = starterPack(trade)

  const catalog = withStarter ? pack.catalog : []
  const { data, error } = await db.rpc('bootstrap_org_with_welcome', {
    p_user: user.id,
    p_email: String(user.email ?? email).trim().toLowerCase(),
    p_name: name,
    p_settings: { ...starterSettings(), email, phone, serviceArea },
    p_catalog: catalog,
    p_templates: withStarter ? pack.templates : [],
    p_trade: trade,
  })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not create your company. Try again.' })
  const r = data as { org_id: string, created: boolean }
  if (r.created) {
    await sendOwnerAlert(r.org_id, { kind: 'signup', email: user.email || email })
      .catch(() => console.warn('[owner-alert] signup delivery incomplete', r.org_id))
  }
  return { orgId: r.org_id, created: r.created }
})
