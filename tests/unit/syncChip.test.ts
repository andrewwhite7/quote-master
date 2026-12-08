import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSyncChipClock, ONLINE_PENDING_DELAY_MS, syncChipFor, type SyncChipState } from '../../app/utils/syncChip'
import type { SyncStatus } from '../../app/utils/sync'

const st = (over: Partial<SyncStatus>): SyncStatus => ({ state: 'idle', lastSynced: null, pending: 0, error: '', ...over })
const ready = { now: ONLINE_PENDING_DELAY_MS, pendingSince: 0 }

afterEach(() => { vi.useRealTimers() })

describe('syncChipFor (#134, #174)', () => {
  it('shows nothing when synced', () => {
    expect(syncChipFor(st({ state: 'idle', lastSynced: '2026-12-08T14:00:00Z' }))).toBeNull()
  })

  it('shows nothing while syncing with nothing pending', () => {
    expect(syncChipFor(st({ state: 'syncing', pending: 0 }))).toBeNull()
  })

  it('hides the online chip until the upload has been waiting', () => {
    const early = { now: ONLINE_PENDING_DELAY_MS - 1, pendingSince: 0 }
    expect(syncChipFor(st({ state: 'syncing', pending: 3 }), early)).toBeNull()
    expect(syncChipFor(st({ state: 'syncing', pending: 3 }))).toBeNull()
  })

  it('shows a neutral pending chip once an in-flight upload has waited', () => {
    expect(syncChipFor(st({ state: 'syncing', pending: 3 }), ready)).toEqual({
      kind: 'pending', label: '3 to upload', icon: 'i-lucide-cloud-upload',
    })
  })

  it('shows the pending chip while a retry is already scheduled', () => {
    expect(syncChipFor(st({ state: 'idle', pending: 2, retrying: true }), ready)).toEqual({
      kind: 'pending', label: '2 to upload', icon: 'i-lucide-cloud-upload',
    })
  })

  it('does not stick on "N to upload" when nothing is scheduled to upload', () => {
    expect(syncChipFor(st({ state: 'idle', pending: 2 }), ready)).toBeNull()
  })

  it('shows nothing when offline with nothing pending', () => {
    expect(syncChipFor(st({ state: 'offline', pending: 0 }))).toBeNull()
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

describe('online pending chip waits (#174)', () => {
  it('shows only after pending has stayed above 0 for the delay', () => {
    vi.useFakeTimers()
    let latest = st({ state: 'syncing', pending: 1 })
    let shown: SyncChipState | null = null
    const clock = createSyncChipClock({ onFire: () => { shown = clock.show(latest) } })
    shown = clock.show(latest)
    expect(shown).toBeNull()
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS - 1)
    expect(shown).toBeNull()
    vi.advanceTimersByTime(1)
    expect(shown).toEqual({ kind: 'pending', label: '1 to upload', icon: 'i-lucide-cloud-upload' })
  })

  it('cancels the wait when pending hits 0 first', () => {
    vi.useFakeTimers()
    let fires = 0
    let latest = st({ state: 'syncing', pending: 2 })
    const clock = createSyncChipClock({ onFire: () => { fires += 1; shown = clock.show(latest) } })
    let shown = clock.show(latest)
    shown = clock.show(st({ state: 'idle', pending: 0 }))
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS + 500)
    expect(fires).toBe(0)
    expect(shown).toBeNull()
    // A new edit starts its own wait. The cancelled one must not reveal it early.
    latest = st({ state: 'syncing', pending: 1 })
    shown = clock.show(latest)
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS - 1)
    expect(shown).toBeNull()
    expect(fires).toBe(0)
  })

  it('shows offline immediately, including while an online wait was running', () => {
    vi.useFakeTimers()
    let fires = 0
    let latest = st({ state: 'syncing', pending: 1 })
    const clock = createSyncChipClock({ onFire: () => { fires += 1; shown = clock.show(latest) } })
    let shown = clock.show(latest)
    latest = st({ state: 'offline', pending: 1 })
    shown = clock.show(latest)
    expect(shown).toEqual({ kind: 'offline', label: 'Offline · 1 to upload', icon: 'i-lucide-wifi-off' })
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS + 500)
    expect(fires).toBe(0)
    expect(clock.show(st({ state: 'offline', pending: 0 }))).toBeNull()
    expect(clock.show(st({ state: 'error', error: 'boom' }))).toEqual({
      kind: 'error', label: 'Sync problem', icon: 'i-lucide-triangle-alert',
    })
  })

  it('counts the wait from when pending became non-zero, including the pre-sync idle', () => {
    vi.useFakeTimers()
    let latest = st({ state: 'idle', pending: 1 })
    let shown: SyncChipState | null = null
    const clock = createSyncChipClock({ onFire: () => { shown = clock.show(latest) } })
    shown = clock.show(latest)
    vi.advanceTimersByTime(1200)
    latest = st({ state: 'syncing', pending: 1 })
    shown = clock.show(latest)
    expect(shown).toBeNull()
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS - 1200)
    expect(shown).toEqual({ kind: 'pending', label: '1 to upload', icon: 'i-lucide-cloud-upload' })
  })
})
