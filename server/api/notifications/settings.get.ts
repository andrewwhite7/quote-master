import { readNotificationSettings } from '../../../shared/utils/customerNotifications'
import { getOrg } from '../../utils/quotes'
import { requireOffice } from '../../utils/team'

// Owner/admin only. Techs cannot view customer notification settings.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const office = await requireOffice(event, 'Only owners and admins can view customer email settings')
  const org = await getOrg(office.orgId)
  return readNotificationSettings(org.settings)
})
