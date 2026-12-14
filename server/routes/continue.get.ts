// Only reached when the OS leaves the link in the browser.
export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  if (/Android/i.test(getHeader(event, 'user-agent') || '')) {
    return sendRedirect(event, 'https://play.google.com/store/apps/details?id=com.squatchflow.app')
  }
  if (process.env.IOS_STORE_LIVE === 'true') {
    return sendRedirect(event, 'https://apps.apple.com/app/id6845286687')
  }
  // Until publication, a 204 keeps Safari on the current web page.
  return sendNoContent(event)
})
