import { requireOffice } from '../../utils/team'
import { loadTuneUpList } from '../../utils/tuneUp'

// Owner and admin only. The company is the caller's membership, not a client id.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const office = await requireOffice(event, 'Only owners and admins can view the tune-up list')
  return loadTuneUpList(office.orgId)
})
