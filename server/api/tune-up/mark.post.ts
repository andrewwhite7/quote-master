import { isTuneUpStatus } from '../../../app/utils/tuneUp'
import { requireOffice } from '../../utils/team'
import { loadTuneUpList, saveTuneUpMark } from '../../utils/tuneUp'

// Body: { rowId, status, cycleKey, orgId? }
// The company is the caller's membership. A row is marked only if it is on
// this company's current due list.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const office = await requireOffice(event, 'Only owners and admins can update the tune-up list')
  const body = await readBody<{ rowId?: string, status?: string, cycleKey?: string, orgId?: string }>(event)
  if (typeof body?.orgId === 'string' && body.orgId && body.orgId !== office.orgId) {
    throw createError({ statusCode: 403, statusMessage: 'That company is not yours' })
  }
  const rowId = typeof body?.rowId === 'string' ? body.rowId.trim() : ''
  const cycleKey = typeof body?.cycleKey === 'string' ? body.cycleKey.trim() : ''
  if (!rowId || rowId.length > 200 || !cycleKey || cycleKey.length > 300 || !isTuneUpStatus(body?.status)) {
    throw createError({ statusCode: 400, statusMessage: 'Pick contacted, booked, or skip' })
  }
  const list = await loadTuneUpList(office.orgId)
  const row = list.rows.find((item) => item.id === rowId)
  if (!row || row.cycleKey !== cycleKey) {
    throw createError({ statusCode: 404, statusMessage: 'That customer is not on this tune-up list' })
  }
  await saveTuneUpMark({
    orgId: office.orgId,
    userId: office.user.id,
    rowId: row.id,
    status: body.status,
    cycleKey: row.cycleKey,
    customerId: row.customerId,
  })
  return { ok: true }
})
