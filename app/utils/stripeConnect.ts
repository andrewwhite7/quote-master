// Stripe Connect states and labels shared by Settings, the setup wizard step 4
// and the Today checklist. Mirrors #308's vocabulary so the two merge cleanly.
// Nothing here depends on #308: with the flag off (default) none of it shows,
// and a missing status endpoint reads as `not_connected`.

export type ConnectState = 'not_connected' | 'incomplete' | 'ready' | 'restricted'

export const CONNECT_BUTTON: Record<ConnectState, string> = {
  not_connected: 'Connect Stripe',
  incomplete: 'Continue setup',
  restricted: 'Continue setup',
  ready: 'Open Stripe Dashboard',
}

/** Card payments can be taken only when the state is `ready`, not when an account merely exists. */
export const connectDone = (s: ConnectState | undefined | null) => s === 'ready'

const STATES: ConnectState[] = ['not_connected', 'incomplete', 'ready', 'restricted']

/** Normalise whatever the status endpoint returns. Anything unknown is not_connected. */
export function parseConnectState(raw: unknown): ConnectState {
  const s = typeof raw === 'object' && raw ? (raw as { state?: unknown }).state : raw
  return STATES.includes(s as ConnectState) ? (s as ConnectState) : 'not_connected'
}

/** Current state, or not_connected when the endpoint is missing or fails. */
export async function fetchConnectState(token: string, orgId: string): Promise<ConnectState> {
  try {
    return parseConnectState(await $fetch(`/api/stripe/connect/status?orgId=${encodeURIComponent(orgId)}`, { headers: { Authorization: `Bearer ${token}` } }))
  } catch {
    return 'not_connected'
  }
}
