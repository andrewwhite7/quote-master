import { defineEventHandler } from 'h3'
import { requirePlatformOwner } from '../../utils/platformGate'
import { platformOverview } from '../../utils/platformOverview'

export default defineEventHandler(async event => {
  const db = await requirePlatformOwner(event)
  return platformOverview(db)
})
