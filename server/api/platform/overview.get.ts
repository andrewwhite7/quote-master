import { defineEventHandler } from 'h3'
import { requirePlatformOwner, withPlatformDocument } from '../../utils/platformGate'
import { platformOverview } from '../../utils/platformOverview'

export default defineEventHandler(async event => {
  return withPlatformDocument(event, async () => {
    const db = await requirePlatformOwner(event)
    return platformOverview(db)
  })
})
