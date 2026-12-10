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

export async function clearDeviceAccountData(): Promise<void> {
  if (typeof localStorage !== 'undefined') clearAccountStorage(localStorage)
  await wipePhotoStore()
  const cacheStore = (globalThis as { caches?: CacheStorage }).caches
  if (!cacheStore) return
  const names = await cacheStore.keys()
  await Promise.all(names.filter(isOfflineCacheName).map((name) => cacheStore.delete(name)))
}
