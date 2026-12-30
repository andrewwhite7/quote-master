// Sign-out must warn immediately from the current pending count.
// Waiting on sync.run() first hid the dialog for several seconds.

export function unsavedSignOutCount(status: { pending?: number, stuck?: number } | null | undefined): number {
  return (status?.pending ?? 0) + (status?.stuck ?? 0)
}

export function signOutWarningText(unsaved: number): string {
  if (!(unsaved > 0)) return ''
  return `${unsaved} change(s) haven't uploaded yet and will be lost if you sign out. Sign out anyway?`
}
