import type { SyncStatus } from './sync'

export interface SyncChipState {
  kind: 'offline' | 'error'
  /** Chip text: the short form of the Settings sync row's wording (#134). */
  label: string
  icon: string
}

/**
 * The top-bar sync chip (#134): shown only when something needs attention —
 * offline with changes still to upload, or a sync problem. Synced, syncing,
 * and offline-with-nothing-pending all show nothing (calm by default). The
 * wording mirrors the Settings sync row (settings.vue's syncLabel).
 */
export function syncChipFor(st: SyncStatus): SyncChipState | null {
  if (st.state === 'error') return { kind: 'error', label: 'Sync problem', icon: 'i-lucide-triangle-alert' }
  if (st.state === 'offline' && st.pending > 0) return { kind: 'offline', label: `Offline · ${st.pending} to upload`, icon: 'i-lucide-wifi-off' }
  return null
}
