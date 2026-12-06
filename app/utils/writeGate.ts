/**
 * One gate for every local write and every sync start.
 * False while this tab is backgrounded (`suspect`), sync has stopped, or it
 * does not hold the company lock. Hidden and pagehide set `suspect` after the
 * holder's last flush. Only a resume that still owns the lock clears it.
 */

let holding = false
let suspect = false
let stopped = false

const fns = {
  syncRun: () => {},
  persist: () => {},
  photoPump: () => {},
}

export function writable(): boolean {
  return holding && !suspect && !stopped
}

export function setWriteHolding(on: boolean) { holding = on }
export function setWriteStopped(on: boolean) { stopped = on }
export function markSuspect() { suspect = true }
export function clearSuspect() { suspect = false }
export function isSuspect() { return suspect }

/** The live sync run, the debounced save, and the photo pump register here. */
export function bindWrites(next: Partial<typeof fns>) {
  if (next.syncRun) fns.syncRun = next.syncRun
  if (next.persist) fns.persist = next.persist
  if (next.photoPump) fns.photoPump = next.photoPump
}

/** Storage event from the other tab. */
export function storageSync() {
  if (!writable()) return
  fns.syncRun()
}

/** Debounced collection save. */
export function pendingSave() {
  if (!writable()) return
  fns.persist()
}

/** 15s photo pump tick, and the kick when a resume is confirmed. */
export function photoTick() {
  if (!writable()) return
  fns.photoPump()
}

export function resetWriteGate() {
  holding = false
  suspect = false
  stopped = false
  fns.syncRun = () => {}
  fns.persist = () => {}
  fns.photoPump = () => {}
}
