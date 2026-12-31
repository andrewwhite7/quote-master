import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { waitForAuthSession } from './authReady'

// Asks the server to email customers whose jobs just finished. A database
// trigger records the first completion when the job uploads (even one made
// offline hours ago); this only nudges delivery. Best effort: if it fails
// or never runs, the rows stay pending until the next job upload or finish
// action in that company. Quiet-hours holds stay pending until a later kick.
export const finishedMailRevision = ref(0)
const MIN_GAP_MS = 5_000
const last = new Map<string, number>()
const queued = new Set<string>()
const inflight = new Map<string, Promise<void>>()
const followUp = new Set<string>()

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
  last.set(orgId, Date.now())
  const run = (async () => {
    try {
      await postJobFinished(db, orgId)
    } catch {
      // Left pending for the next job upload or finish action.
    } finally {
      finishedMailRevision.value++
    }
  })()
  inflight.set(orgId, run)
  try {
    await run
  } finally {
    inflight.delete(orgId)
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
