// The build this deployment is running, for the app's update check. Answered
// by the server on every request (never by a CDN or browser cache): Vercel's
// CDN ignores the ?t= cache-buster on the static /version.json, so around a
// deploy that file could tell an old build it was current.
//
// Also clears Vercel's skew cookie. A document load is not pinned and gets the
// newest deploy, but the service worker answers a reload with fetch("/"), and
// that fetch IS pinned to the __vdpl deployment — so Check for updates and the
// banner reloaded a parked session into the same build (issue #29). The check
// already calls this route with dpl= (which reaches the newest deploy, and is
// not intercepted by the worker). Clearing the cookie here lets the worker's
// follow-up fetch of "/" land on the newest deploy too. The cookie is HttpOnly,
// so the page cannot clear it itself.
export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store, max-age=0')
  deleteCookie(event, '__vdpl', {
    path: '/',
    sameSite: 'lax',
    secure: true,
    httpOnly: true,
  })
  return { id: useRuntimeConfig().public.appVersion }
})
