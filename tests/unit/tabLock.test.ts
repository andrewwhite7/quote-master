import { describe, expect, it, vi } from 'vitest'
import { claimTab, holdsTabLock, lockIsHeldOrPending } from '../../app/utils/tabLock'

describe('lock query before a channel fallback', () => {
  const name = 'qm-org'

  it('stays queued when the company lock is held or pending', () => {
    expect(lockIsHeldOrPending({ held: [{ name }], pending: [] }, name)).toBe(true)
    expect(lockIsHeldOrPending({ held: [], pending: [{ name }] }, name)).toBe(true)
  })

  it('does not treat a different lock, or an empty snapshot, as this company', () => {
    expect(lockIsHeldOrPending({ held: [{ name: 'qm-other' }], pending: [] }, name)).toBe(false)
    expect(lockIsHeldOrPending({ held: [], pending: [] }, name)).toBe(false)
    expect(lockIsHeldOrPending(undefined, name)).toBe(false)
  })

  it('a lone tab whose lock request never grants still becomes owner', async () => {
    vi.useFakeTimers()
    const mem = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v) },
      removeItem: (k: string) => { mem.delete(k) },
    })
    vi.stubGlobal('navigator', {
      locks: {
        query: async () => ({ held: [], pending: [{ name: 'qm-co' }] }),
        request(lockName: string, opts: { steal?: boolean, signal?: AbortSignal } | ((lock: { name: string }) => unknown), cb?: (lock: { name: string }) => unknown) {
          const options = typeof opts === 'function' ? {} : opts
          const callback = typeof opts === 'function' ? opts : cb!
          if (options.signal?.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'))
          options.signal?.addEventListener('abort', () => { /* rejection is returned below when already aborted */ })
          if (options.steal) {
            return Promise.resolve(callback({ name: lockName }))
          }
          return new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          })
        },
      },
    })
    let owner = false
    const pending = claimTab('co', {
      onGranted() { owner = true },
      onLost() {},
    })
    await vi.advanceTimersByTimeAsync(300)
    await pending
    expect(owner).toBe(false)
    expect(holdsTabLock()).toBe(false)
    await vi.advanceTimersByTimeAsync(4000)
    expect(owner).toBe(true)
    expect(holdsTabLock()).toBe(true)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})
