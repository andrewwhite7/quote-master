// The build this deployment is running, for the app's update check. Answered
// by the server on every request (never by a CDN or browser cache): Vercel's
// CDN ignores the ?t= cache-buster on the static /version.json, so around a
// deploy that file could tell an old build it was current.
//
// `?unpin=1` clears Vercel's skew cookie. A document load is not pinned, but a
// service worker's fetch("/") is, so a reload stayed on the build already open.
// Only the update itself sends unpin=1. A plain check — including the one that
// runs whenever the app comes to the foreground — must leave __vdpl alone, or a
// phone still running the old JavaScript would fetch chunks from the new deploy.
export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store, max-age=0')
  if (getQuery(event).unpin === '1') {
    deleteCookie(event, '__vdpl', {
      path: '/',
      sameSite: 'lax',
      secure: true,
      httpOnly: true,
    })
  }
  return { id: useRuntimeConfig().public.appVersion }
})
