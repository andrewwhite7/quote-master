import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSyncChipClock, ONLINE_PENDING_DELAY_MS, ONLINE_PENDING_MIN_VISIBLE_MS, syncChipFor, type SyncChipState } from '../../app/utils/syncChip'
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

  it('does not show the chip for a normal edit that settles in about 3s', () => {
    vi.useFakeTimers()
    let latest = st({ state: 'syncing', pending: 1 })
    let shown: SyncChipState | null = null
    const clock = createSyncChipClock({ onFire: () => { shown = clock.show(latest) } })
    shown = clock.show(latest)
    vi.advanceTimersByTime(3000)
    expect(shown).toBeNull()
    latest = st({ state: 'idle', pending: 0 })
    shown = clock.show(latest)
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS)
    expect(shown).toBeNull()
  })

  it('keeps a chip that just appeared visible for at least a second', () => {
    vi.useFakeTimers()
    let latest = st({ state: 'syncing', pending: 1 })
    let shown: SyncChipState | null = null
    const clock = createSyncChipClock({ onFire: () => { shown = clock.show(latest) } })
    shown = clock.show(latest)
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS)
    expect(shown?.kind).toBe('pending')
    latest = st({ state: 'idle', pending: 0 })
    shown = clock.show(latest)
    expect(shown?.kind).toBe('pending')
    vi.advanceTimersByTime(ONLINE_PENDING_MIN_VISIBLE_MS - 1)
    expect(shown?.kind).toBe('pending')
    vi.advanceTimersByTime(1)
    expect(shown).toBeNull()
  })

  it('shows the neutral chip for a slow upload that stays pending, then hides once it has been up', () => {
    vi.useFakeTimers()
    let latest = st({ state: 'syncing', pending: 1 })
    let shown: SyncChipState | null = null
    const clock = createSyncChipClock({ onFire: () => { shown = clock.show(latest) } })
    shown = clock.show(latest)
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS)
    expect(shown).toEqual({ kind: 'pending', label: '1 to upload', icon: 'i-lucide-cloud-upload' })
    vi.advanceTimersByTime(5000)
    expect(shown?.kind).toBe('pending')
    latest = st({ state: 'idle', pending: 0 })
    shown = clock.show(latest)
    expect(shown).toBeNull()
  })
})

describe('sync chip layout (#174)', () => {
  it('overlays the page instead of pushing content down', () => {
    const src = readFileSync(new URL('../../app/components/SyncChip.vue', import.meta.url), 'utf8')
    const css = src.slice(src.indexOf('<style'))
    // position: fixed removes the row from document flow, so showing or
    // hiding it cannot move the page. The old in-flow padding was the 44px jump.
    expect(css).toContain('position: fixed')
    expect(css).not.toContain('padding: 8px 12px 0')
    // Sits above the tab bar and the money / action bar, and clears the home indicator.
    expect(css).toContain('var(--tabbar-h, 0px)')
    expect(css).toContain('var(--actionbar-h, 0px)')
    expect(css).toContain('var(--safe-bottom)')
    expect(css).toContain('env(safe-area-inset-left)')
    expect(css).toContain('env(safe-area-inset-right)')
  })

  it('keeps the chip off the last row and clear of the toaster (#176)', () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
    const chip = read('../../app/components/SyncChip.vue')
    // 44px tap target, and the row's real height is published while it shows.
    expect(chip).toContain('min-height: 44px')
    expect(chip).toContain("useBarHeight(row, '--syncchip-h')")
    const css = read('../../app/assets/main.css')
    expect(css).toContain('--syncchip-h: 0px')
    // Lists (quotes, jobs, invoices, customers, Recently deleted) use .page.
    expect(css).toMatch(/\.page \{[^}]*var\(--syncchip-h, 0px\)/)
    for (const rel of [
      '../../app/components/QuotesBoard.vue',
      '../../app/components/JobsBoard.vue',
      '../../app/pages/invoices/index.vue',
      '../../app/components/CustomersBoard.vue',
      '../../app/pages/deleted.vue',
    ]) {
      expect(read(rel)).toContain('class="page"')
    }
    // Detail pages replace that padding, so they name the variable themselves.
    for (const rel of [
      '../../app/pages/q/[id]/index.vue',
      '../../app/pages/jobs/[id]/index.vue',
      '../../app/pages/invoices/[id].vue',
      '../../app/pages/customers/[id].vue',
    ]) {
      expect(read(rel)).toContain('var(--syncchip-h, 0px)')
    }
    // Form pages with no bottom bar (#178).
    for (const rel of [
      '../../app/pages/jobs/new.vue',
      '../../app/pages/jobs/[id]/edit.vue',
      '../../app/pages/equipment/[equipmentId].vue',
      '../../app/pages/templates/[id].vue',
    ]) {
      expect(read(rel)).toContain('var(--syncchip-h, 0px)')
    }
    // .page and the toaster use the chip's safe-area max().
    expect(css).toMatch(/\.page \{[^}]*max\(var\(--tabbar-h, 0px\), var\(--safe-bottom\)/)
    expect(read('../../app/app.vue')).toContain('max(var(--tabbar-h,0px)_+_var(--actionbar-h,0px),var(--safe-bottom,0px))')
    // The toaster lifts by the same height, and sits on its old spot when the chip is hidden.
    expect(read('../../app/app.vue')).toContain('var(--syncchip-h,0px)')
  })
})

describe('refused changes keep the chip up (#196)', () => {
  it('shows an attention chip when idle, nothing scheduled, and a change is refused', () => {
    expect(syncChipFor(st({ state: 'idle', pending: 1, refused: 1 }))).toEqual({
      kind: 'refused', label: '1 change needs attention', icon: 'i-lucide-triangle-alert',
    })
  })

  it('pluralizes and never says uploading', () => {
    const chip = syncChipFor(st({ state: 'idle', pending: 3, refused: 2 }))
    expect(chip?.label).toBe('2 changes need attention')
    expect(chip?.label).not.toMatch(/upload/i)
  })

  it('shows at once, without the online wait, through the clock', () => {
    const clock = createSyncChipClock()
    expect(clock.show(st({ state: 'idle', pending: 1, refused: 1 }), 0)?.kind).toBe('refused')
    clock.stop()
  })

  it('drops the chip once the refused change is gone', () => {
    const clock = createSyncChipClock()
    clock.show(st({ state: 'idle', pending: 1, refused: 1 }), 0)
    expect(clock.show(st({ state: 'idle', pending: 0, refused: 0 }), 10)).toBeNull()
    clock.stop()
  })

  it('still hides ordinary leftovers that are not refused', () => {
    expect(syncChipFor(st({ state: 'idle', pending: 2, refused: 0 }), ready)).toBeNull()
  })

  it('offline and error keep their own chips', () => {
    expect(syncChipFor(st({ state: 'error', pending: 1, refused: 1 }))?.kind).toBe('error')
    expect(syncChipFor(st({ state: 'offline', pending: 1, refused: 1 }))?.kind).toBe('offline')
  })

  it('counts a failed photo upload, online or offline (#210)', () => {
    expect(syncChipFor(st({ state: 'idle', photosFailed: 1 }))).toEqual({
      kind: 'refused', label: '1 photo not uploaded', icon: 'i-lucide-image-off',
    })
    expect(syncChipFor(st({ state: 'idle', photosFailed: 2 }))?.label).toBe('2 photos not uploaded')
    expect(syncChipFor(st({ state: 'offline', pending: 0, photosFailed: 1 }))?.label).toBe('1 photo not uploaded')
    expect(syncChipFor(st({ state: 'offline', pending: 2, photosFailed: 1 }))?.kind).toBe('offline')
    expect(syncChipFor(st({ state: 'idle', photosFailed: 0 }))).toBeNull()
  })

  it('shows a failed photo through the real clock, in every state the chip can be in (#210)', () => {
    const clock = createSyncChipClock({ schedule: () => 0 as unknown as ReturnType<typeof setTimeout>, cancel: () => {} })
    const photo = { kind: 'refused', label: '2 photos not uploaded', icon: 'i-lucide-image-off' }
    expect(clock.show(st({ state: 'idle', pending: 0, photosFailed: 2 }), 0)).toEqual(photo)
    expect(clock.show(st({ state: 'offline', pending: 0, photosFailed: 2 }), 10)).toEqual(photo)
    expect(clock.show(st({ state: 'idle', pending: 1, photosFailed: 2 }), 20)).toEqual(photo)
    expect(clock.show(st({ state: 'syncing', pending: 1, photosFailed: 2 }), 30)).toEqual(photo)
    // Offline with changes waiting keeps its own chip.
    expect(clock.show(st({ state: 'offline', pending: 2, photosFailed: 2 }), 40)?.kind).toBe('offline')
    // Once they upload, the chip goes.
    expect(clock.show(st({ state: 'idle', pending: 0, photosFailed: 0 }), 50)).toBeNull()
    clock.stop()
  })
})
