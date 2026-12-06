// One writer per company on this device.
//
// Each tab keeps its own copy of every collection and used to save the whole
// list. Two open tabs would overwrite each other, and a reload would then
// upload records the tab had never edited because the sync log and the lists
// came from different tabs. The tab that holds `qm-<org>` is the only one
// that runs sync or writes those keys. Web Locks when the browser has them
// (released automatically if the tab is killed, including iOS discarding a
// PWA). BroadcastChannel plus a short-lived leader key when it doesn't.

import { ref } from 'vue'

export const otherTab = ref(false)
export const takingOver = ref(false)
export const handoffFailed = ref(false)

const CHANNEL = 'qm-tabs'
const STALE_MS = 3500
const HEARTBEAT_MS = 1000

interface Hold { orgId: string, release: () => void }
interface Hooks {
  onGranted: () => void
  /**
   * `flush` is true for a voluntary handoff (Use here, back-forward cache):
   * write this tab's copy, then step aside. False when another tab already
   * took the lock: do not write, or the stale copy lands on top of theirs.
   */
  onLost: (reason: { flush: boolean }) => void | Promise<void>
}

interface Leader { id: string, ts: number }
type Mode = 'locks' | 'channel'

const tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

let mode: Mode = 'locks'
let wantedOrg = ''
let hold: Hold | null = null
let hooks: Hooks | null = null
let handing = false
let lockQueued = false
let waitAbort: AbortController | null = null
let channel: BroadcastChannel | null = null
let heartbeat: ReturnType<typeof setInterval> | undefined
let followTimer: ReturnType<typeof setInterval> | undefined
let sawOther = false
let storageHooked = false
/** Bumps when a new channel claim starts, so an older re-check can't also become holder. */
let claimSeq = 0

const leaderKey = (orgId: string) => `qm.${orgId}.leader`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** True when this origin already holds or is waiting for the company lock. */
export function lockIsHeldOrPending(snapshot: { held?: readonly { name?: string }[], pending?: readonly { name?: string }[] } | null | undefined, name: string) {
  const rows = [...(snapshot?.held ?? []), ...(snapshot?.pending ?? [])]
  return rows.some((l) => l.name === name)
}

export function holdsTabLock() {
  return !!hold
}

/** True while this tab is waiting to become the writer (it must not start another claim). */
export function tabClaimPending() {
  return lockQueued || !!followTimer
}

function locksAvailable() {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
}

function bus() {
  if (typeof BroadcastChannel === 'undefined') return null
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = onMessage
  }
  return channel
}

function hookStorage() {
  if (storageHooked || typeof window === 'undefined') return
  storageHooked = true
  addEventListener('storage', (ev) => {
    // Same-tab writes don't fire this. The holder deleting its leader key,
    // or a handoff ping when BroadcastChannel is missing, arrives this way.
    const e = ev as StorageEvent
    if (hold && e.key === `qm.${hold.orgId}.handoff` && e.newValue) void handoffTab()
    if (!hold && mode === 'channel' && wantedOrg && e.key === leaderKey(wantedOrg) && !e.newValue) void takeChannel(wantedOrg)
  })
}

function onMessage(e: MessageEvent) {
  const d = e.data as { type?: string, org?: string, id?: string } | null
  if (!d?.type || !d.org || d.id === tabId) return
  if (d.type === 'who' && hold?.orgId === d.org) {
    bus()?.postMessage({ type: 'leader', org: d.org, id: tabId })
  }
  if (d.type === 'leader' && d.org === wantedOrg) sawOther = true
  if (d.type === 'release' && hold?.orgId === d.org) void handoffTab()
  if (d.type === 'released' && mode === 'channel' && !hold && d.org === wantedOrg) void takeChannel(wantedOrg)
}

function askRelease(orgId: string) {
  const ch = bus()
  if (ch) {
    ch.postMessage({ type: 'release', org: orgId, id: tabId })
    return
  }
  // No BroadcastChannel (very old WebKit): one control key, not a collection.
  try { localStorage.setItem(`qm.${orgId}.handoff`, JSON.stringify({ id: tabId, ts: Date.now() })) } catch { /* private mode */ }
}

function readLeader(orgId: string): Leader | null {
  try { return JSON.parse(localStorage.getItem(leaderKey(orgId)) || 'null') } catch { return null }
}

function writeLeader(orgId: string) {
  localStorage.setItem(leaderKey(orgId), JSON.stringify({ id: tabId, ts: Date.now() } satisfies Leader))
}

function stopHeartbeat() {
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = undefined
}

function stopFollower() {
  if (followTimer) clearInterval(followTimer)
  followTimer = undefined
}

/**
 * Ask to be the writer for this company.
 * Resolves true if this tab holds the lock now. Resolves false if another
 * tab does: `otherTab` is set, and this tab is still queued so it takes over
 * when the holder closes or hands off. `onGranted` also runs in that later case.
 */
export function claimTab(orgId: string, next: Hooks): Promise<boolean> {
  hooks = next
  wantedOrg = orgId
  hookStorage()
  bus()
  if (hold?.orgId === orgId) return Promise.resolve(true)
  mode = locksAvailable() ? 'locks' : 'channel'
  if (mode === 'locks') {
    if (lockQueued) return Promise.resolve(false)
    return queueLock(orgId)
  }
  return claimChannel(orgId)
}

/**
 * A request that hasn't been granted after a couple of seconds. Stay queued
 * when this company lock is held or pending (including a suspended iOS tab).
 * Fall back to the channel only when Web Locks can't be asked, or the query fails.
 */
async function fallbackIfLocksUnusable(name: string, ac: AbortController) {
  if (hold || ac.signal.aborted || !wantedOrg) return
  if (typeof navigator === 'undefined' || !navigator.locks?.query) {
    ac.abort()
    return
  }
  try {
    const snap = await Promise.race([
      navigator.locks.query(),
      sleep(1000).then(() => { throw new Error('locks query hung') }),
    ])
    if (hold || ac.signal.aborted) return
    if (lockIsHeldOrPending(snap, name)) return
    // Query succeeded. A missing entry is not proof the lock is free: a live
    // holder may not be listed. Stay on the pause screen.
  } catch {
    if (!hold && !ac.signal.aborted) ac.abort()
  }
}

function queueLock(orgId: string): Promise<boolean> {
  const name = `qm-${orgId}`
  const ac = new AbortController()
  waitAbort = ac
  lockQueued = true
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      // Sign-out clears wantedOrg before aborting. Don't raise the pause over the login screen.
      if (!ok && wantedOrg === orgId) otherTab.value = true
      resolve(ok)
    }
    // A free lock is granted in a task. If that doesn't happen, another tab
    // has it: show the pause, but stay queued (don't abort) so a close or
    // "Use here" hands it over. Fall back only when locks itself is unusable.
    // A suspended holder (iOS) can't answer a ping, and still holds the lock.
    const pauseTimer = setTimeout(() => finish(false), 250)
    const hungTimer = setTimeout(() => { void fallbackIfLocksUnusable(name, ac) }, 2000)
    const clearWait = () => { clearTimeout(pauseTimer); clearTimeout(hungTimer) }
    let releaseFn = () => {}
    const released = new Promise<void>((r) => { releaseFn = r })
    let request: Promise<unknown>
    try {
      request = navigator.locks.request(name, { signal: ac.signal }, async () => {
      clearWait()
      if (ac.signal.aborted) return
      lockQueued = false
      hold = { orgId, release: releaseFn }
      try { hooks?.onGranted() } catch (err) { console.error(err) }
      finish(true)
      await released
      if (hold?.release === releaseFn) hold = null
    })
    } catch {
      request = Promise.reject(new Error('locks unavailable'))
    }
    request.catch(() => {
      clearWait()
      lockQueued = false
      // The pause may already be showing (settled). A lone tab whose lock
      // request never grants still needs the channel path.
      if (!hold && wantedOrg === orgId && mode === 'locks') {
        mode = 'channel'
        void claimChannel(orgId).then((ok) => { if (!settled) finish(ok) })
        return
      }
      finish(false)
    })
  })
}

async function claimChannel(orgId: string): Promise<boolean> {
  if (hold?.orgId === orgId) return true
  sawOther = false
  bus()?.postMessage({ type: 'who', org: orgId, id: tabId })
  await sleep(200)
  if (wantedOrg !== orgId) return false
  const cur = readLeader(orgId)
  const freshOther = !!cur && cur.id !== tabId && Date.now() - cur.ts < STALE_MS
  if (sawOther || freshOther) {
    otherTab.value = true
    startFollower(orgId)
    return false
  }
  return takeChannel(orgId)
}

async function takeChannel(orgId: string): Promise<boolean> {
  if (mode !== 'channel') return false
  if (hold?.orgId === orgId) return true
  const seq = ++claimSeq
  writeLeader(orgId)
  // A same-turn read sees only this tab's write. Wait, then check again, so
  // two tabs that claim together don't both call onGranted.
  await sleep(50 + Math.floor(Math.random() * 101))
  if (seq !== claimSeq || wantedOrg !== orgId || mode !== 'channel') return false
  if (readLeader(orgId)?.id !== tabId) {
    otherTab.value = true
    startFollower(orgId)
    return false
  }
  if (hold?.orgId === orgId) return true
  stopFollower()
  hold = {
    orgId,
    release: () => {
      if (readLeader(orgId)?.id === tabId) localStorage.removeItem(leaderKey(orgId))
    },
  }
  startHeartbeat(orgId)
  try { hooks?.onGranted() } catch (err) { console.error(err) }
  return true
}

function startHeartbeat(orgId: string) {
  stopHeartbeat()
  heartbeat = setInterval(() => {
    if (!hold || hold.orgId !== orgId || mode !== 'channel') return
    const cur = readLeader(orgId)
    if (cur && cur.id !== tabId) {
      // Another tab already owns the key. Don't flush: our lists are stale.
      hold = null
      stopHeartbeat()
      otherTab.value = true
      void hooks?.onLost({ flush: false })
      if (wantedOrg) startFollower(wantedOrg)
      return
    }
    writeLeader(orgId)
  }, HEARTBEAT_MS)
}

function startFollower(orgId: string) {
  if (followTimer) return
  followTimer = setInterval(() => {
    if (hold || mode !== 'channel' || wantedOrg !== orgId) return
    const cur = readLeader(orgId)
    if (!cur || Date.now() - cur.ts >= STALE_MS) void takeChannel(orgId)
  }, HEARTBEAT_MS)
}

/**
 * The holder writes everything it still has, drops its copy, and gives the
 * lock up. The next queued tab reloads from storage and becomes the writer.
 */
export async function handoffTab() {
  if (!hold || handing) return
  handing = true
  const release = hold.release
  try {
    await hooks?.onLost({ flush: true })
  } catch (err) { console.error(err) }
  hold = null
  try { release() } catch { /* already released */ }
  otherTab.value = true
  bus()?.postMessage({ type: 'released', org: wantedOrg, id: tabId })
  handing = false
  if (!wantedOrg) return
  if (mode === 'locks') queueLock(wantedOrg)
  else startFollower(wantedOrg)
}

/** Sign-out or switching company: drop the lock without handing the screen over. */
export function releaseTabLock() {
  const org = wantedOrg
  wantedOrg = ''
  stopHeartbeat()
  stopFollower()
  if (hold) {
    const release = hold.release
    hold = null
    try { release() } catch { /* already released */ }
  } else {
    waitAbort?.abort()
  }
  waitAbort = null
  lockQueued = false
  if (org && mode === 'channel') {
    try {
      if (readLeader(org)?.id === tabId) localStorage.removeItem(leaderKey(org))
    } catch { /* ignore */ }
  }
}

/** "Use here": ask the holder to flush and step aside, then wait until we have the lock. */
export async function useHere() {
  if (!wantedOrg || takingOver.value) return
  if (holdsTabLock()) return
  takingOver.value = true
  handoffFailed.value = false
  try {
    askRelease(wantedOrg)
    const start = Date.now()
    while (!holdsTabLock() && Date.now() - start < 5000) await sleep(50)
    handoffFailed.value = !holdsTabLock()
  } finally {
    takingOver.value = false
  }
}
