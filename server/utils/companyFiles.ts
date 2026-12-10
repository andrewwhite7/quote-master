import type { SupabaseClient } from '@supabase/supabase-js'

// Files live in storage, which an organization delete does not reach.
const BUCKETS = ['logos', 'agreements', 'job-photos'] as const

function missingStorage(error: { message?: string, statusCode?: string | number }): boolean {
  const message = error.message ?? ''
  return error.statusCode === 404 || error.statusCode === '404' || /bucket not found|not found/i.test(message)
}

async function removeFolder(db: SupabaseClient, bucket: string, prefix: string, depth: number): Promise<void> {
  if (depth > 6) throw new Error('Company files are nested too deep to delete')
  const files: string[] = []
  const folders: string[] = []
  const limit = 100
  for (let offset = 0; ; offset += limit) {
    const { data, error } = await db.storage.from(bucket).list(prefix, { limit, offset })
    if (error) {
      if (missingStorage(error)) return
      throw new Error(error.message)
    }
    const page = data ?? []
    for (const item of page) {
      const path = prefix ? `${prefix}/${item.name}` : item.name
      // Folders come back without an object id. Files have one.
      if (item.id == null) folders.push(path)
      else files.push(path)
    }
    if (page.length < limit) break
  }
  for (let i = 0; i < files.length; i += 100) {
    const slice = files.slice(i, i + 100)
    const { error } = await db.storage.from(bucket).remove(slice)
    if (error && !missingStorage(error)) throw new Error(error.message)
  }
  for (const folder of folders) await removeFolder(db, bucket, folder, depth + 1)
}

/** Remove logos, agreements, and job photos stored under this company id. */
export async function removeCompanyFiles(db: SupabaseClient, orgId: string): Promise<void> {
  for (const bucket of BUCKETS) await removeFolder(db, bucket, orgId, 0)
}
