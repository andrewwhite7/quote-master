import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'

// Asks the server to email customers whose jobs just finished. A database
// trigger records the first completion when the job uploads (even one made
// offline hours ago); this only nudges delivery. Best effort: if it fails
// or never runs, the rows stay pending and the next sync in that company
// delivers them. Quiet-hours holds stay pending until a later kick.
export const finishedMailRevision = ref(0)
const MIN_GAP_MS = 5_000
const last = new Map<string, number>()
const queued = new Set<string>()

export async function sendJobFinishedNotifications(db: SupabaseClient, orgId: string, uploaded = false): Promise<void> {
  const wait = MIN_GAP_MS - (Date.now() - (last.get(orgId) ?? 0))
  if (!uploaded && wait > 0) {
    if (!queued.has(orgId)) {
      queued.add(orgId)
      setTimeout(() => { queued.delete(orgId); void sendJobFinishedNotifications(db, orgId) }, wait + 50)
    }
    return
  }
  last.set(orgId, Date.now())
  try {
    const { data: { session } } = await db.auth.getSession()
    if (!session) return
    await $fetch('/api/jobs/job-finished', {
      method: 'POST',
      body: { orgId },
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
  } catch {
    // Left pending for the next sync.
  } finally {
    finishedMailRevision.value++
  }
}
