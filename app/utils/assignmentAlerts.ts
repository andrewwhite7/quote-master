import type { SupabaseClient } from '@supabase/supabase-js'

// Asks the server to email anyone a job was just assigned to. A database
// trigger records each assignment when the job uploads (even one made offline
// hours ago); this only nudges delivery. Best effort: if it fails or never
// runs, the rows stay pending and the next manager sync in that company
// delivers them.
const MIN_GAP_MS = 5_000
const last = new Map<string, number>()
const queued = new Set<string>()

export async function sendAssignmentAlerts(db: SupabaseClient, orgId: string): Promise<void> {
  const wait = MIN_GAP_MS - (Date.now() - (last.get(orgId) ?? 0))
  if (wait > 0) {
    // Too soon after the last call: try once more when the gap is over.
    if (!queued.has(orgId)) {
      queued.add(orgId)
      setTimeout(() => { queued.delete(orgId); void sendAssignmentAlerts(db, orgId) }, wait + 50)
    }
    return
  }
  last.set(orgId, Date.now())
  try {
    const { data: { session } } = await db.auth.getSession()
    if (!session) return
    await $fetch('/api/jobs/assignment-alerts', {
      method: 'POST',
      body: { orgId },
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
  } catch {
    // Left pending for the next sync.
  }
}
