import { describe, expect, it } from 'vitest'
import { clearAccountStorage, clearSignOutOrgCaches, isAccountLocalKey, isOfflineCacheName, isSignOutOrgCacheKey, type AccountStorage } from '../../app/utils/accountCache'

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

  it('marks org caches for sign-out and leaves preferences and parked outboxes', () => {
    expect(isSignOutOrgCacheKey('qm.org-1.team')).toBe(true)
    expect(isSignOutOrgCacheKey('qm.org-1.recentPicks')).toBe(true)
    expect(isSignOutOrgCacheKey('qm.billing.org-1')).toBe(true)
    expect(isSignOutOrgCacheKey('qm.membership')).toBe(true)
    expect(isSignOutOrgCacheKey('qm.org-1.user-a.quotes')).toBe(false)
    expect(isSignOutOrgCacheKey('qm.lastEmail')).toBe(false)
    expect(isSignOutOrgCacheKey('sf-color-mode')).toBe(false)
  })

  it('clears org caches on sign-out and keeps color mode', () => {
    const storage = memoryStorage({
      'qm.org-1.team': '[{"userId":"u1","name":"Pat","email":"pat@example.com","role":"tech"}]',
      'qm.org-1.recentPicks': '["item-1"]',
      'qm.billing.org-1': '{}',
      'qm.membership': '{"orgId":"org-1"}',
      'qm.logoUpload.org-1.user-a': '{}',
      'qm.gs.hidden.user-a.org-1': '1',
      'qm.org-1.user-b.quotes': '[{"id":"parked"}]',
      'qm.lastEmail': 'pat@example.com',
      'sf-color-mode': 'dark',
      'sf-sidebar': 'collapsed',
    })
    clearSignOutOrgCaches(storage)
    expect(storage.keys().sort()).toEqual([
      'qm.lastEmail',
      'qm.org-1.user-b.quotes',
      'sf-color-mode',
      'sf-sidebar',
    ])
  })
})
