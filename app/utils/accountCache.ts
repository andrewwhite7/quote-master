import { wipePhotoStore } from './photoStore'

// Device copies of the signed-in account. `qm.billing.*` is the billing
// snapshot PR #239 will write; clear it even though that code is not here yet.
// Other `qm.` keys are the offline store (quotes, sync, membership, …).

export function isAccountLocalKey(key: string): boolean {
  return key.startsWith('qm.')
}

/** Service-worker caches that hold the offline app (`qm-<build>`). */
export function isOfflineCacheName(name: string): boolean {
  return name.startsWith('qm-') || name.startsWith('qm.')
}

export interface AccountStorage {
  length: number
  key: (index: number) => string | null
  removeItem: (key: string) => void
}

export function clearAccountStorage(storage: AccountStorage): void {
  const doomed: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key && isAccountLocalKey(key)) doomed.push(key)
  }
  for (const key of doomed) storage.removeItem(key)
}

// Sign-out keeps device preferences and another person's parked outbox (#204).
// It still drops every org-scoped cache: team list, recent picks, billing,
// membership, leftover company keys, and this session's upload/checklist flags.
const KEEP_ON_SIGN_OUT = new Set(['qm.lastEmail', 'qm.debugSyncCaller'])
const LEGACY_COMPANY_KEYS = new Set([
  'qm.quotes', 'qm.activity', 'qm.customers', 'qm.templates', 'qm.catalog',
  'qm.jobs', 'qm.invoices', 'qm.equipment', 'qm.photos', 'qm.warranties', 'qm.settings',
])
const ORG_LEVEL_NAMES = new Set([
  'team', 'recentPicks', 'leader', 'handoff', 'user', 'syncedFor', 'sync',
  'quotes', 'activity', 'customers', 'templates', 'catalog', 'jobs',
  'invoices', 'equipment', 'photos', 'warranties', 'settings',
])

/**
 * True for company/org caches that a real sign-out must remove.
 * Color mode (`sf-color-mode`), the sidebar, and `qm.lastEmail` stay.
 * Per-person keys (`qm.<org>.<user>.*`) stay here: closeStore wipes the
 * person who signed out, and another person's parked outbox is left alone.
 */
export function isSignOutOrgCacheKey(key: string): boolean {
  if (!key.startsWith('qm.') || KEEP_ON_SIGN_OUT.has(key)) return false
  if (key.startsWith('qm.view.')) return false
  if (key === 'qm.membership' || key === 'qm.memberships' || key === 'qm.activeOrgId' || key === 'qm.recentPicks') return true
  if (LEGACY_COMPANY_KEYS.has(key)) return true
  if (key.startsWith('qm.billing.') || key.startsWith('qm.logoUpload.') || key.startsWith('qm.gs.hidden.') || key.startsWith('qm.agreement.')) return true
  const parts = key.split('.')
  if (parts.length < 3 || !ORG_LEVEL_NAMES.has(parts[2]!)) return false
  // `qm.<org>.team` and leftover `qm.<org>.quotes` / `qm.<org>.sync.at`.
  // `qm.<org>.<user>.quotes` has a user id in parts[2], so it is not matched.
  return parts.length === 3 || parts[2] === 'sync'
}

export function clearSignOutOrgCaches(storage: AccountStorage): void {
  const doomed: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key && isSignOutOrgCacheKey(key)) doomed.push(key)
  }
  for (const key of doomed) storage.removeItem(key)
}

/** Drop org-scoped localStorage caches after a real sign-out. */
export function clearLocalOrgCaches(): void {
  if (typeof localStorage === 'undefined') return
  try { clearSignOutOrgCaches(localStorage) } catch { /* private mode */ }
}

export async function clearDeviceAccountData(): Promise<void> {
  if (typeof localStorage !== 'undefined') clearAccountStorage(localStorage)
  await wipePhotoStore()
  const cacheStore = (globalThis as { caches?: CacheStorage }).caches
  if (!cacheStore) return
  const names = await cacheStore.keys()
  await Promise.all(names.filter(isOfflineCacheName).map((name) => cacheStore.delete(name)))
}
