// The build this deployment is running, for the app's update check. Answered
// by the server on every request (never by a CDN or browser cache): Vercel's
// CDN ignores the ?t= cache-buster on the static /version.json, so around a
// deploy that file could tell an old build it was current.
export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store, max-age=0')
  return { id: useRuntimeConfig().public.appVersion }
})
