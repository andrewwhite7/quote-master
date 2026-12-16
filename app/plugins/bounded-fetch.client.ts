import { boundedFetch } from '~/utils/boundedFetch'

// Runs before the Supabase plugin (order -20). That plugin awaits getSession
// before the app mounts. These calls are only given a deadline; a failure
// stays a network error so a blocked host does not look like a rejected token.
// The boot screen (spa-loading-template.html) is what the person sees if that
// wait runs long. It does not change the fetch result.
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
    w[MARK] = true
  },
})
