import {
  parseNotificationPatch,
  readNotificationSettings,
} from '../../../shared/utils/customerNotifications'
import { getOrg } from '../../utils/quotes'
import { adminClient, requireOffice } from '../../utils/team'

// Owner/admin only. Techs cannot change customer notification settings.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const office = await requireOffice(event, 'Only owners and admins can change customer email settings')
  const body = await readBody(event)
  if (body && typeof body === 'object' && 'orgId' in body) {
    const claimed = (body as { orgId?: unknown }).orgId
    if (typeof claimed === 'string' && claimed.length > 0 && claimed !== office.orgId) {
      throw createError({ statusCode: 403, statusMessage: 'That company is not yours' })
    }
  }
  const parsed = parseNotificationPatch(body)
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: parsed.error })

  const org = await getOrg(office.orgId)
  const current = (org.settings ?? {}) as Record<string, unknown>
  const next = {
    ...current,
    ...parsed.patch,
    notifyChannel: readNotificationSettings({ ...current, ...parsed.patch }).notifyChannel,
  }
  const { error } = await adminClient().from('organizations').update({ settings: next }).eq('id', office.orgId)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Couldn’t save customer email settings' })
  return readNotificationSettings(next)
})
