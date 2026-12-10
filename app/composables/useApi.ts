// Calls to our own server routes, signed with the current session.
// Native shell uses Capacitor server.url (hosted origin), so relative /api paths work.
export function useApi() {
  const supabase = useSupabaseClient()
  return async function api<T = unknown>(path: string, method: 'GET' | 'POST' | 'PATCH', body?: unknown): Promise<T> {
    const { data: { session } } = await supabase.auth.getSession()
    try {
      return await $fetch<T>(path, {
        method,
        body: body as Record<string, unknown> | undefined,
        headers: session ? { Authorization: `Bearer ${session.access_token}` } : {},
      })
    } catch (e) {
      const err = e as { data?: { statusMessage?: string, message?: string }, message?: string }
      throw new Error(err.data?.statusMessage || err.data?.message || (navigator.onLine ? err.message : "You're offline. Try again with signal.") || 'Something went wrong')
    }
  }
}
