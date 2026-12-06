/**
 * One gate for every local write and every sync start.
 * False while this tab is backgrounded (`suspect`), sync has stopped, or it
 * does not hold the company lock. Hidden and pagehide set `suspect` after the
 * holder's last flush. Only a resume that still owns the lock clears it.
 */

let holding = false
let suspect = false
let stopped = false
/** A save was asked for while the gate was shut. Replayed after a confirmed hold. */
let saveDue = false
/** Bumps when the tab is shown or frozen, so a hide-time upload cannot continue. */
let hideGen = 0

export function bumpHideGen() { hideGen++ }
export function currentHideGen() { return hideGen }

/**
 * The upload started at hide may keep going only while this tab is still
 * hidden, still the holder, and nothing has resumed or frozen it.
 */
export function hiddenFlushMayWrite(captured: number, hidden: boolean) {
  return captured === hideGen && hidden && holding && !stopped
}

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
function publishSuspect() {
  if (typeof window === 'undefined') return
  ;(window as unknown as { __qmSuspect?: boolean }).__qmSuspect = suspect
}

export function markSuspect() { suspect = true; publishSuspect() }
export function clearSuspect() { suspect = false; publishSuspect() }
export function isSuspect() { return suspect }

/** True while this tab may still be the holder and is only waiting on the resume check. */
export function deferInput(): boolean {
  return holding && suspect && !stopped
}

/** Remember an edit that arrived while suspect, instead of dropping its save. */
export function noteDeferredSave() { saveDue = true }

/** Drop a deferred save when the hold is lost. Do not write it. */
export function dropDeferredSave() { saveDue = false }

/**
 * After confirmStillHolder() returns true: write every list now, including
 * edits made while suspect and any debounced save that fired in that window.
 */
export function commitHeldEdits() {
  if (!writable()) return
  saveDue = false
  fns.persist()
}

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
  if (!writable()) {
    saveDue = true
    return
  }
  saveDue = false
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
  saveDue = false
  hideGen = 0
  fns.syncRun = () => {}
  fns.persist = () => {}
  fns.photoPump = () => {}
}
