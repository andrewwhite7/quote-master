/**
 * True on the page a sign-in lands on with a token still in the address: the
 * Google `?code` or the one-time `?token_hash`. The session is about to change
 * there, so the session plugin must not start (or refresh) the store from the
 * previous person's cached membership. /confirm starts the store itself (#210).
 */
export function isSignInLanding(pathname: string, search: string): boolean {
  if (!pathname.startsWith('/confirm')) return false
  const q = new URLSearchParams(search)
  return !!(q.get('code') || q.get('token_hash'))
}
