import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { waitForAuthSession } from './authReady'

// Asks the server to email customers whose jobs just finished. A database
// trigger records the first completion when the job uploads (even one made
// offline hours ago); this only nudges delivery. Best effort: if it fails
// or never runs, the rows stay pending until a later kick. Quiet-hours holds
// and failed kicks retry on a throttled plain sync, not on every page load.
export const finishedMailRevision = ref(0)
export const JOB_FINISHED_RETRY_MS = 10 * 60_000
const MIN_GAP_MS = 5_000
const last = new Map<string, number>()
const queued = new Set<string>()
const inflight = new Map<string, Promise<void>>()
const followUp = new Set<string>()

const kickStorageKey = (orgId: string) => `qm.jobFinishedKick.${orgId}`

function readPersistedKick(orgId: string): number {
  try {
    if (typeof localStorage === 'undefined') return 0
    return Number(localStorage.getItem(kickStorageKey(orgId)) || 0) || 0
  } catch {
    return 0
  }
}

function writePersistedKick(orgId: string, at: number) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(kickStorageKey(orgId), String(at))
  } catch {
    // Private mode: the in-memory gap still collapses a burst in this tab.
  }
}

/** True when this company has not kicked in the last 10 minutes on this device. */
export function jobFinishedRetryDue(orgId: string, now = Date.now()): boolean {
  const prev = Math.max(last.get(orgId) ?? 0, readPersistedKick(orgId))
  return now - prev >= JOB_FINISHED_RETRY_MS
}

function markKicked(orgId: string, at = Date.now()) {
  last.set(orgId, at)
  writePersistedKick(orgId, at)
}

/**
 * Retry path for quiet-hours holds and failed kicks. One POST per company
 * per 10 minutes on this device, including across tabs and remounts.
 */
export async function retryJobFinishedNotifications(db: SupabaseClient, orgId: string): Promise<void> {
  if (!jobFinishedRetryDue(orgId)) return
  markKicked(orgId)
  await sendJobFinishedNotifications(db, orgId, true)
}

export async function sendJobFinishedNotifications(db: SupabaseClient, orgId: string, uploaded = false): Promise<void> {
  const running = inflight.get(orgId)
  if (running) {
    followUp.add(orgId)
    await running
    return
  }
  const wait = MIN_GAP_MS - (Date.now() - (last.get(orgId) ?? 0))
  if (!uploaded && wait > 0) {
    if (!queued.has(orgId)) {
      queued.add(orgId)
      setTimeout(() => { queued.delete(orgId); void sendJobFinishedNotifications(db, orgId) }, wait + 50)
    }
    return
  }
  markKicked(orgId)
  const run = (async () => {
    try {
      await postJobFinished(db, orgId)
    } catch {
      // Left pending for the next throttled retry or finish action.
    } finally {
      finishedMailRevision.value++
    }
  })()
  inflight.set(orgId, run)
  try {
    await run
  } finally {
    inflight.delete(orgId)
    // A finish that landed while this POST was in flight still needs a kick.
    // uploaded=true skips the 5s gap so that follow-up is not delayed.
    if (followUp.delete(orgId)) await sendJobFinishedNotifications(db, orgId, true)
  }
}

function isUnauthorized(error: unknown) {
  const e = error as { statusCode?: number, status?: number, data?: { statusCode?: number } }
  return e?.statusCode === 401 || e?.status === 401 || e?.data?.statusCode === 401
}

async function postJobFinished(db: SupabaseClient, orgId: string) {
  // First sign-in can kick delivery before the restored session is usable.
  // Wait, then retry once after a refresh so a background 401 is not left behind.
  let session = (await db.auth.getSession()).data.session
  if (!session) session = await waitForAuthSession(db)
  if (!session) return
  const send = (token: string) => $fetch('/api/jobs/job-finished', {
    method: 'POST',
    body: { orgId },
    headers: { Authorization: `Bearer ${token}` },
  })
  try {
    await send(session.access_token)
  } catch (error) {
    if (!isUnauthorized(error)) throw error
    // Do not call refreshSession here. A failed refresh can clear the session
    // and the app then sends the person to sign-in. Retry only if a newer
    // token is already available.
    const again = (await db.auth.getSession()).data.session
    const token = again?.access_token
    if (!token || token === session.access_token) throw error
    await send(token)
  }
}
