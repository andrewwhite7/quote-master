import { HANDOFF_HOST } from '../../app/utils/appHandoff'

// Only reached when the OS leaves the link in the browser.
// Off by default (NUXT_PUBLIC_APP_HANDOFF_ENABLED) and only on the handoff host.
export default defineEventHandler((event) => {
  const flags = useRuntimeConfig(event).public
  if (flags.appHandoffEnabled !== true || getRequestHost(event) !== HANDOFF_HOST) {
    throw createError({ statusCode: 404 })
  }
  setHeader(event, 'Cache-Control', 'private, no-store')
  if (/Android/i.test(getHeader(event, 'user-agent') || '')) {
    return sendRedirect(event, 'https://play.google.com/store/apps/details?id=com.squatchflow.app')
  }
  if (flags.iosStoreLive === true) {
    return sendRedirect(event, 'https://apps.apple.com/app/id6845286687')
  }
  // Until publication, a 204 keeps Safari on the current web page.
  return sendNoContent(event)
})
