import { describe, expect, it } from 'vitest'
import { clearAccountStorage, isAccountLocalKey, isOfflineCacheName, type AccountStorage } from '../../app/utils/accountCache'

function memoryStorage(initial: Record<string, string>): AccountStorage & { keys: () => string[] } {
  const data = { ...initial }
  const keys = () => Object.keys(data)
  return {
    get length() { return keys().length },
    key: (index) => keys()[index] ?? null,
    removeItem: (key) => { delete data[key] },
    keys,
  }
}

describe('account cache', () => {
  it('clears qm.billing and the rest of the offline store, and leaves other keys', () => {
    const storage = memoryStorage({
      'qm.billing.snapshot': 'secret',
      'qm.billing.company': '1',
      'qm.membership': '{"userId":"a"}',
      'qm.lastEmail': 'a@example.com',
      'qm.org.user.quotes': '[]',
      'sf-sidebar': 'collapsed',
      'nuxt-color-mode': 'dark',
    })
    expect(isAccountLocalKey('qm.billing.snapshot')).toBe(true)
    expect(isAccountLocalKey('sf-sidebar')).toBe(false)
    clearAccountStorage(storage)
    expect(storage.keys().sort()).toEqual(['nuxt-color-mode', 'sf-sidebar'])
  })

  it('treats the offline app cache as account data', () => {
    expect(isOfflineCacheName('qm-v3')).toBe(true)
    expect(isOfflineCacheName('qm.photos')).toBe(true)
    expect(isOfflineCacheName('workbox')).toBe(false)
  })
})
