/**
 * SIGNED_OUT from the auth client. A person signing out should clear this
 * device. A refresh that failed because the host could not be reached must
 * not: that event is not a sign-out, and wiping would delete unsynced edits.
 */
export function shouldWipeOnSignedOut(userInitiated: boolean, hostUnreachable: boolean): boolean {
  if (userInitiated) return true
  if (hostUnreachable) return false
  return true
}
