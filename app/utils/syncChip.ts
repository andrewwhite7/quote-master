import type { SyncStatus } from './sync'

export interface SyncChipState {
  kind: 'offline' | 'error'
  /** Chip text: the short form of the Settings sync row's wording (#134). */
  label: string
  icon: string
}

/**
 * The top-bar sync chip (#134, #170). Visible while offline, while a sync
 * problem is outstanding, or while any change is still unsynced — including
 * during a probe. A probe that has not finished is not "synced", and hiding
 * for that gap is what made the chip blink out for several seconds (#170).
 * Hidden only when online and fully synced (idle or syncing, nothing pending).
 * The wording is the short form of the Settings sync row.
 */
export function syncChipFor(st: SyncStatus): SyncChipState | null {
  if (st.state === 'error') return { kind: 'error', label: 'Sync problem', icon: 'i-lucide-triangle-alert' }
  if (st.state === 'offline') {
    return {
      kind: 'offline',
      label: st.pending > 0 ? `Offline · ${st.pending} to upload` : 'Offline',
      icon: 'i-lucide-wifi-off',
    }
  }
  if (st.pending > 0) return { kind: 'offline', label: `${st.pending} to upload`, icon: 'i-lucide-cloud-upload' }
  return null
}
