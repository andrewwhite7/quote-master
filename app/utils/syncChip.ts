import type { SyncStatus } from './sync'

export interface SyncChipState {
  kind: 'offline' | 'error' | 'pending'
  /** Chip text: the short form of the Settings sync row's wording (#134). */
  label: string
  icon: string
}

/**
 * How long an online upload must already be waiting before the chip appears.
 * A normal save finishes sooner, so the in-flow chip never shifts the page.
 * Offline and error do not wait (#170, #174).
 */
export const ONLINE_PENDING_DELAY_MS = 2500

/**
 * The top-bar sync chip (#134, #170, #174).
 *
 * Shown at once for a sync problem, and for offline with changes still here.
 * Offline with nothing waiting is hidden: Settings already says the device
 * is offline, and #134 only asked for the chip when something needs attention.
 *
 * The online "N to upload" chip waits until pending has stayed above 0 for
 * ONLINE_PENDING_DELAY_MS, and only while a sync is in flight or a retry is
 * already scheduled. A run that ended idle with records push is holding back
 * must not leave the chip up. Pass `clock` from createSyncChipClock.
 */
export function syncChipFor(
  st: SyncStatus,
  clock?: { now: number, pendingSince: number | null },
): SyncChipState | null {
  if (st.state === 'error') return { kind: 'error', label: 'Sync problem', icon: 'i-lucide-triangle-alert' }
  if (st.state === 'offline') {
    if (st.pending <= 0) return null
    return { kind: 'offline', label: `Offline · ${st.pending} to upload`, icon: 'i-lucide-wifi-off' }
  }
  if (st.pending <= 0 || (st.state !== 'syncing' && !st.retrying)) return null
  const since = clock?.pendingSince
  if (since == null || (clock?.now ?? 0) - since < ONLINE_PENDING_DELAY_MS) return null
  return { kind: 'pending', label: `${st.pending} to upload`, icon: 'i-lucide-cloud-upload' }
}

export interface SyncChipClock {
  /** Latest chip for this status. `now` is for tests; the app uses the clock. */
  show(st: SyncStatus | null, now?: number): SyncChipState | null
  stop(): void
}

/**
 * Owns the online-pending wait. Call `show` whenever status changes. `onFire`
 * runs once the wait elapses so the caller can read `show` again. The wait
 * cancels if pending hits 0 first. Offline and error return on the same call.
 */
export function createSyncChipClock(opts?: {
  onFire?: () => void
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  cancel?: (id: ReturnType<typeof setTimeout>) => void
}): SyncChipClock {
  const schedule = opts?.schedule ?? ((fn, ms) => setTimeout(fn, ms))
  const cancel = opts?.cancel ?? ((id) => { clearTimeout(id) })
  let since: number | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  function clearTimer() {
    if (timer !== undefined) {
      cancel(timer)
      timer = undefined
    }
  }

  function stop() {
    since = null
    clearTimer()
  }

  function arm(now: number) {
    if (since == null || timer !== undefined) return
    const wait = ONLINE_PENDING_DELAY_MS - (now - since)
    if (wait <= 0) return
    timer = schedule(() => {
      timer = undefined
      opts?.onFire?.()
    }, wait)
  }

  function show(st: SyncStatus | null, now = Date.now()): SyncChipState | null {
    if (!st) { stop(); return null }
    if (st.state === 'error') {
      if (st.pending <= 0) stop()
      else {
        if (since == null) since = now
        clearTimer()
      }
      return syncChipFor(st)
    }
    if (st.pending <= 0) { stop(); return null }
    // Keep the start time across offline so coming back does not wait again
    // and pop the row a second time. The offline chip itself is immediate.
    if (since == null) since = now
    if (st.state === 'offline') {
      clearTimer()
      return syncChipFor(st)
    }
    const elapsed = now - since >= ONLINE_PENDING_DELAY_MS
    const due = st.state === 'syncing' || !!st.retrying
    if (!due) {
      // Pending, but nothing is uploading and nothing is scheduled. That is
      // a record push is holding back. Forget the spent wait so a later
      // short sync cannot flash the chip.
      if (elapsed) { since = null; clearTimer() }
      else arm(now)
      return null
    }
    if (!elapsed) { arm(now); return null }
    clearTimer()
    return syncChipFor(st, { now, pendingSince: since })
  }

  return { show, stop }
}
