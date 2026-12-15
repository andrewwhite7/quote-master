import { defineEventHandler, setHeader } from 'h3'
import { requirePlatformOwner, withPlatformDocument } from '../../utils/platformGate'
import { platformOverview } from '../../utils/platformOverview'
import { dashboardHtml } from '../../utils/platformHtml'

// Keep the document outside the SPA and its offline navigation cache.
export default defineEventHandler(async event => {
  return withPlatformDocument(event, async () => {
    const db = await requirePlatformOwner(event)
    const snapshot = await platformOverview(db)
    setHeader(event, 'content-type', 'text/html; charset=utf-8')
    return dashboardHtml(snapshot)
  })
})
