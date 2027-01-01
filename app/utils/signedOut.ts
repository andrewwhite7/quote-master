/**
 * SIGNED_OUT from the auth client. A person signing out should clear this
 * device. A refresh that failed because the host could not be reached must
 * not: that event is not a sign-out, and wiping would delete unsynced edits.
 * A dead refresh token is a real sign-out for auth, but unsynced work stays
 * so the next sign-in can upload it.
 */
export function shouldWipeOnSignedOut(userInitiated: boolean, hostUnreachable: boolean, deadSession = false): boolean {
  if (userInitiated) return true
  if (hostUnreachable || deadSession) return false
  return true
}
