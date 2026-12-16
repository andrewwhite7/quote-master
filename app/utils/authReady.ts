import type { Session, SupabaseClient } from '@supabase/supabase-js'

/**
 * The first in-app open can query before the auth client has restored the
 * session. Wait for a session, but not forever: a blocked host must surface
 * an error instead of an empty card.
 */
export function waitForAuthSession(client: SupabaseClient, ms = 4_000): Promise<Session | null> {
  return client.auth.getSession().then(({ data, error }) => {
    if (data.session) return data.session
    // A failed refresh is not "still restoring". Waiting would hold the card on a blank host.
    if (error) return null
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        subscription.unsubscribe()
        resolve(null)
      }, ms)
      const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
        if (!session) return
        clearTimeout(timer)
        subscription.unsubscribe()
        resolve(session)
      })
    })
  })
}
