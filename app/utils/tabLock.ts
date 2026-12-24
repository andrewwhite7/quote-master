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

/** Stamp the moment this tab learns it no longer holds the company lock. */
function markLockLost() {
  if (typeof window === 'undefined') return
  const w = window as unknown as { __qmLockLost?: number }
  if (w.__qmLockLost) return
  w.__qmLockLost = typeof performance !== 'undefined' ? performance.now() : Date.now()
}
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
/** Set while this tab is taking a lock with steal, so the aborted waiter does not start a second writer. */
let stealing = false
/** Client id from the last lock we were granted, so a stolen lock is visible on resume. */
let ourClientId = ''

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

/** True when the query snapshot still shows this tab holding `qm-<org>`. */
function stillOwnsLock(row: { clientId?: string } | undefined) {
  if (!row) return false
  if (ourClientId && row.clientId !== ourClientId) return false
  return true
}

/**
 * A resume can run while `holding` is still true even though another tab stole
 * the lock (the rejection never arrived). If we no longer own it, drop the
 * lock without writing and stay paused.
 */
const QUERY_MS = 1000

/** Drop the lock without writing and show the pause screen. Never reports ownership. */
async function giveUpLock(): Promise<false> {
  if (!hold) {
    otherTab.value = true
    return false
  }
  const release = hold.release
  hold = null
  try { await hooks?.onLost({ flush: false }) } catch { /* still drop it */ }
  try { release() } catch { /* already released */ }
  otherTab.value = true
  return false
}

export async function confirmStillHolder(): Promise<boolean> {
  if (!hold) return false
  if (mode !== 'locks' || typeof navigator === 'undefined' || !navigator.locks?.query) return true
  const orgId = hold.orgId
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), QUERY_MS)
  })
  let snap: Awaited<ReturnType<LockManager['query']>> | 'timeout'
  try {
    snap = await Promise.race([
      navigator.locks.query().finally(() => { if (timer) clearTimeout(timer) }),
      timeout,
    ])
  } catch {
    if (timer) clearTimeout(timer)
    return !!hold
  }
  if (timer) clearTimeout(timer)
  // A query that never comes back is the same as a stolen lock: do not keep writing.
  if (snap === 'timeout') return giveUpLock()
  if (!hold || hold.orgId !== orgId) return false
  const row = snap.held?.find((l) => l.name === `qm-${orgId}`)
  if (stillOwnsLock(row)) return true
  return giveUpLock()
}

async function noteOurClient(name: string) {
  try {
    const snap = await navigator.locks?.query()
    const id = snap?.held?.find((l) => l.name === name)?.clientId
    if (id) ourClientId = id
  } catch { /* a missing id just skips the resume check */ }
}

/**
 * Take the company lock away from a holder that cannot answer (a suspended
 * iOS tab, or a request that never grants). The previous holder's request
 * promise rejects; that tab must treat it as an involuntary loss.
 */
async function stealLock(orgId: string) {
  if (!orgId || holdsTabLock() || !navigator.locks?.request) return
  const name = `qm-${orgId}`
  stealing = true
  try { waitAbort?.abort() } catch { /* the waiter is replaced by the steal */ }
  waitAbort = null
  lockQueued = false
  // Let the aborted waiter's rejection run before the steal is granted, so it
  // is ignored instead of looking like someone stole the lock from us.
  await Promise.resolve()
  try {
    await new Promise<void>((resolve) => {
      let releaseFn = () => {}
      const released = new Promise<void>((r) => { releaseFn = r })
      let request: Promise<unknown>
      try {
        request = navigator.locks.request(name, { steal: true }, async () => {
          mode = 'locks'
          lockQueued = false
          hold = { orgId, release: releaseFn }
          void noteOurClient(name)
          try { hooks?.onGranted() } catch (err) { console.error(err) }
          resolve()
          await released
          if (hold?.release === releaseFn) hold = null
        })
      } catch {
        resolve()
        return
      }
      request.catch(() => { onLockRejected(orgId) })
    })
  } finally {
    stealing = false
  }
}

/** The browser took this lock away (steal) or the request failed. */
function onLockRejected(orgId: string) {
  if (stealing && !hold) return
  if (hold) {
    // Stolen. Stay on the pause screen until this tab's own Use here.
    const release = hold.release
    hold = null
    void hooks?.onLost({ flush: false })
    try { release() } catch { /* already released */ }
    otherTab.value = true
    return
  }
  if (!stealing && wantedOrg === orgId && mode === 'locks') {
    mode = 'channel'
    void claimChannel(orgId)
  }
}

/**
 * Nobody answered and the lock still hasn't been granted. Steal it so a lone
 * tab (or a tab whose holder is suspended) becomes the writer. A live holder
 * that answered `who` is left alone.
 */
async function recoverHungLock(ac: AbortController) {
  if (hold || ac.signal.aborted || !wantedOrg) return
  sawOther = false
  bus()?.postMessage({ type: 'who', org: wantedOrg, id: tabId })
  await sleep(400)
  if (hold || ac.signal.aborted || sawOther || !wantedOrg) return
  await stealLock(wantedOrg)
}

function queueLock(orgId: string): Promise<boolean> {
  const name = `qm-${orgId}`
  // One waiter. Cancel the previous request before starting another, so a
  // handoff and a steal can't each leave a request nothing else can abort.
  const previous = waitAbort
  const ac = new AbortController()
  waitAbort = ac
  lockQueued = true
  if (previous && !previous.signal.aborted) previous.abort()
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
    // has it: show the pause, but stay queued. If nobody answers within a few
    // seconds, steal so a lone or suspended-holder tab doesn't stay paused.
    const pauseTimer = setTimeout(() => finish(false), 250)
    const hungTimer = setTimeout(() => { void recoverHungLock(ac) }, 3000)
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
      void noteOurClient(name)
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
      // A newer queueLock already replaced this waiter. Still settle the
      // promise: an abort within the 250ms pause leaves it pending otherwise.
      if (waitAbort !== ac) {
        finish(false)
        return
      }
      lockQueued = false
      onLockRejected(orgId)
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
      markLockLost()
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
  if (mode === 'locks' && navigator.locks?.query) {
    try {
      const snap = await navigator.locks.query()
      const row = snap.held?.find((l) => l.name === `qm-${hold?.orgId}`)
      const stillOurs = !!row && (!ourClientId || !row.clientId || row.clientId === ourClientId)
      if (!stillOurs && hold) {
        handing = false
        const release = hold.release
        hold = null
        await hooks?.onLost({ flush: false })
        try { release() } catch { /* already released */ }
        otherTab.value = true
        return
      }
    } catch { /* if we can't tell, a live Use here still flushes */ }
  }
  if (!hold) { handing = false; return }
  const held = hold
  const release = held.release
  try {
    await hooks?.onLost({ flush: true })
  } catch (err) { console.error(err) }
  // A steal during the flush already paused this tab and must not queue again.
  if (hold !== held) { handing = false; return }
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
  // A previous takeover can hold the lock while the pause screen is still up
  // (store start aborted). Treat that as success so the caller can resume.
  if (holdsTabLock()) {
    otherTab.value = false
    return
  }
  takingOver.value = true
  handoffFailed.value = false
  try {
    // After a steal this tab is not queued. Join the line before asking the
    // holder to release, or the holder's own requeue takes the lock back and
    // this tab only gets it later by stealing, with no flush.
    if (mode === 'locks' && !lockQueued && !holdsTabLock()) queueLock(wantedOrg)
    askRelease(wantedOrg)
    const start = Date.now()
    let stole = false
    while (!holdsTabLock() && Date.now() - start < 5000) {
      // A suspended holder can't flush and release. Steal after a short wait.
      if (!stole && mode === 'locks' && Date.now() - start >= 3000) {
        stole = true
        await stealLock(wantedOrg)
      }
      if (!holdsTabLock()) await sleep(50)
    }
    if (holdsTabLock()) otherTab.value = false
    handoffFailed.value = !holdsTabLock()
  } finally {
    takingOver.value = false
  }
}
