import type { SyncStatus } from './sync'

export interface SyncChipState {
  kind: 'offline' | 'error' | 'pending' | 'refused'
  /** Chip text: the short form of the Settings sync row's wording (#134). */
  label: string
  icon: string
}

/**
 * How long an online upload must already be waiting before the chip appears.
 * A normal save settles in about 3s, so 2.5s let the chip flash. 4s stays
 * past that. Offline and error do not wait (#170, #174).
 */
export const ONLINE_PENDING_DELAY_MS = 4000

/**
 * Once the online chip does appear, keep it up at least this long so a save
 * that finishes a moment later cannot blink it.
 */
export const ONLINE_PENDING_MIN_VISIBLE_MS = 1000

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
 * must not leave the chip up. The clock also keeps a chip that just appeared
 * visible for ONLINE_PENDING_MIN_VISIBLE_MS. Pass `clock` from createSyncChipClock.
 */
export function syncChipFor(
  st: SyncStatus,
  clock?: { now: number, pendingSince: number | null },
): SyncChipState | null {
  if (st.state === 'error') return { kind: 'error', label: 'Sync problem', icon: 'i-lucide-triangle-alert' }
  const photos = st.photosFailed ?? 0
  const photoChip: SyncChipState | null = photos > 0
    ? { kind: 'refused', label: `${photos} photo${photos > 1 ? 's' : ''} not uploaded`, icon: 'i-lucide-image-off' }
    : null
  if (st.state === 'offline') {
    if (st.pending <= 0) return photoChip
    return { kind: 'offline', label: `Offline · ${st.pending} to upload`, icon: 'i-lucide-wifi-off' }
  }
  // Refused changes never retry on their own, so idle with nothing scheduled
  // is exactly when the chip must stay up (#196). No wait: it needs attention.
  const n = st.refused ?? 0
  if (n > 0) {
    return { kind: 'refused', label: `${n} change${n > 1 ? 's' : ''} need${n > 1 ? '' : 's'} attention`, icon: 'i-lucide-triangle-alert' }
  }
  const stuck = st.stuck ?? 0
  if (stuck > 0) {
    return { kind: 'refused', label: `${stuck} change${stuck > 1 ? 's' : ''} not confirmed`, icon: 'i-lucide-triangle-alert' }
  }
  if (photoChip) return photoChip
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
 * Owns the online-pending wait and the minimum time that chip stays up.
 * Call `show` whenever status changes. `onFire` runs when a wait elapses so
 * the caller can read `show` again. The appear-wait cancels if pending hits 0
 * first. Offline and error return on the same call, with no minimum hold
 * when offline and nothing is pending.
 */
export function createSyncChipClock(opts?: {
  onFire?: () => void
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  cancel?: (id: ReturnType<typeof setTimeout>) => void
}): SyncChipClock {
  const schedule = opts?.schedule ?? ((fn, ms) => setTimeout(fn, ms))
  const cancel = opts?.cancel ?? ((id) => { clearTimeout(id) })
  let since: number | null = null
  /** When the online "N to upload" chip itself appeared. */
  let pendingShownAt: number | null = null
  /** That chip, kept up so a short appearance cannot blink. */
  let held: SyncChipState | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  /** When the armed timer will fire. A later arm must not push this out. */
  let deadline: number | null = null

  function clearTimer() {
    if (timer !== undefined) cancel(timer)
    timer = undefined
    deadline = null
  }

  function stop() {
    since = null
    pendingShownAt = null
    held = null
    clearTimer()
  }

  function arm(now: number, wait: number) {
    if (wait <= 0) return
    const at = now + wait
    if (deadline != null && at >= deadline - 5) return
    clearTimer()
    deadline = at
    timer = schedule(() => {
      timer = undefined
      deadline = null
      opts?.onFire?.()
    }, wait)
  }

  function hold(now: number): SyncChipState | null {
    if (!held || pendingShownAt == null) return null
    const left = ONLINE_PENDING_MIN_VISIBLE_MS - (now - pendingShownAt)
    if (left <= 0) return null
    arm(now, left)
    return held
  }

  function reveal(chip: SyncChipState, now: number): SyncChipState {
    if (chip.kind === 'pending') {
      if (pendingShownAt == null) pendingShownAt = now
      held = chip
    } else {
      pendingShownAt = null
      held = null
    }
    clearTimer()
    return chip
  }

  function show(st: SyncStatus | null, now = Date.now()): SyncChipState | null {
    if (!st) { stop(); return null }
    // Nothing waiting, and the device is offline: never keep a leftover chip.
    const photosFailed = (st.photosFailed ?? 0) > 0
    if (st.state === 'offline' && st.pending <= 0) {
      // A failed photo still needs attention offline (#210).
      if (photosFailed) return reveal(syncChipFor(st)!, now)
      stop()
      return null
    }
    if (st.state === 'error') {
      if (st.pending <= 0) since = null
      else if (since == null) since = now
      return reveal(syncChipFor(st)!, now)
    }
    if (st.state === 'offline') {
      if (since == null) since = now
      return reveal(syncChipFor(st)!, now)
    }
    // Refused changes and failed photos never clear on their own wait: show now.
    if ((st.refused ?? 0) > 0 || photosFailed) return reveal(syncChipFor(st)!, now)
    if (st.pending <= 0) {
      const kept = hold(now)
      if (kept) { since = null; return kept }
      stop()
      return null
    }
    // Keep the start time across offline so coming back does not wait again.
    if (since == null) since = now
    const elapsed = now - since >= ONLINE_PENDING_DELAY_MS
    const due = st.state === 'syncing' || !!st.retrying
    if (!due || !elapsed) {
      if (!due && elapsed) {
        // Pending, but nothing is uploading and nothing is scheduled. That is
        // a record push is holding back. Forget the spent wait so a later
        // short sync cannot flash the chip.
        since = null
        clearTimer()
      } else {
        arm(now, ONLINE_PENDING_DELAY_MS - (now - since))
      }
      const kept = hold(now)
      if (kept) return kept
      pendingShownAt = null
      held = null
      return null
    }
    return reveal(syncChipFor(st, { now, pendingSince: since })!, now)
  }

  return { show, stop }
}
