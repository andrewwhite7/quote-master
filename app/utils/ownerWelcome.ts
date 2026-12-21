/** Ask the server to send the owner welcome. Idempotent: a finished welcome returns done. */
export async function requestOwnerWelcome(
  orgId: string,
  token: string,
  post: typeof $fetch = $fetch,
): Promise<{ done: boolean }> {
  if (!orgId || !token) return { done: false }
  try {
    const res = await post<{ done?: boolean } | undefined>('/api/onboarding/welcome', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { orgId },
    })
    // Keep retrying unless the server says the welcome is finished.
    return { done: res?.done !== false }
  } catch (err) {
    console.error('[welcome] owner welcome request failed', err)
    return { done: false }
  }
}
