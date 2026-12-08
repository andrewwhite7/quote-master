import { describe, it, expect } from 'vitest'
import { syncChipFor } from '../../app/utils/syncChip'
import type { SyncStatus } from '../../app/utils/sync'

const st = (over: Partial<SyncStatus>): SyncStatus => ({ state: 'idle', lastSynced: null, pending: 0, error: '', ...over })

describe('syncChipFor (#134)', () => {
  it('shows nothing when synced', () => {
    expect(syncChipFor(st({ state: 'idle', lastSynced: '2026-12-08T14:00:00Z' }))).toBeNull()
  })

  it('shows nothing while syncing with nothing pending', () => {
    expect(syncChipFor(st({ state: 'syncing', pending: 0 }))).toBeNull()
  })

  it('stays visible while a sync is in flight and changes are still unsynced', () => {
    expect(syncChipFor(st({ state: 'syncing', pending: 3 }))).toEqual({
      kind: 'offline', label: '3 to upload', icon: 'i-lucide-cloud-upload',
    })
  })

  it('stays visible when a run ended idle with changes still unsynced', () => {
    expect(syncChipFor(st({ state: 'idle', pending: 2 }))).toEqual({
      kind: 'offline', label: '2 to upload', icon: 'i-lucide-cloud-upload',
    })
  })

  it('shows Offline when offline with nothing pending', () => {
    expect(syncChipFor(st({ state: 'offline', pending: 0 }))).toEqual({
      kind: 'offline', label: 'Offline', icon: 'i-lucide-wifi-off',
    })
  })

  it('shows the offline chip with the pending count', () => {
    expect(syncChipFor(st({ state: 'offline', pending: 1 }))).toEqual({
      kind: 'offline', label: 'Offline · 1 to upload', icon: 'i-lucide-wifi-off',
    })
    expect(syncChipFor(st({ state: 'offline', pending: 7 }))?.label).toBe('Offline · 7 to upload')
  })

  it('shows the sync problem chip on error, even with nothing pending', () => {
    expect(syncChipFor(st({ state: 'error', error: 'boom' }))).toEqual({
      kind: 'error', label: 'Sync problem', icon: 'i-lucide-triangle-alert',
    })
    expect(syncChipFor(st({ state: 'error', error: 'boom', pending: 2 }))?.kind).toBe('error')
  })
})
