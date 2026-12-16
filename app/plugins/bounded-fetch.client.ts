import { boundedFetch, shouldHoldAuthCookie } from '~/utils/boundedFetch'

// Runs before the Supabase plugin (order -20). That plugin awaits getSession
// and getClaims before the app mounts, so a blocked host used to leave a
// blank page until the browser gave up.
const MARK = '__sfBoundedFetch'

export default defineNuxtPlugin({
  name: 'bounded-fetch',
  enforce: 'pre',
  order: -50,
  setup() {
    const w = window as Window & { [MARK]?: boolean }
    if (w[MARK]) return
    const original = window.fetch.bind(window)
    window.fetch = (input, init) => boundedFetch(original, input, init)
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')
    if (cookie?.get && cookie.set) {
      Object.defineProperty(Document.prototype, 'cookie', {
        configurable: true,
        get() { return cookie.get!.call(this) },
        set(value: string) {
          // A blocked refresh is reported as a bad token, and the client then
          // expires the saved cookie. Keep it so Try again can reconnect.
          if (shouldHoldAuthCookie() && /sb-[^=]*auth-token/i.test(value) && /max-age=0|expires=Thu, 01 Jan 1970/i.test(value)) return
          cookie.set!.call(this, value)
        },
      })
    }
    w[MARK] = true
  },
})
