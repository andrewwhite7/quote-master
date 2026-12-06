import { describe, expect, it, vi } from 'vitest'
import { claimTab, handoffTab, holdsTabLock, lockIsHeldOrPending, otherTab, releaseTabLock } from '../../app/utils/tabLock'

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

  it('a steal during a slow handoff leaves the lock with the new tab', async () => {
    releaseTabLock()
    otherTab.value = false
    const calls: { steal?: boolean, signal?: AbortSignal }[] = []
    let rejectHeld: (e: unknown) => void = () => {}
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    })
    vi.stubGlobal('navigator', {
      locks: {
        query: async () => ({ held: [{ name: 'qm-co', clientId: 'us' }], pending: [] }),
        request(lockName: string, opts: { steal?: boolean, signal?: AbortSignal } | ((lock: { name: string }) => unknown), cb?: (lock: { name: string }) => unknown) {
          const options = typeof opts === 'function' ? {} : opts
          const callback = (typeof opts === 'function' ? opts : cb)!
          calls.push({ steal: !!options.steal, signal: options.signal })
          if (options.steal) return Promise.resolve(callback({ name: lockName }))
          return new Promise((resolve, reject) => {
            rejectHeld = reject
            options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            let release: () => void = () => {}
            const released = new Promise<void>((r) => { release = r })
            void Promise.resolve(callback({ name: lockName })).then(() => released).then(resolve, reject)
            void release
          })
        },
      },
    })
    let finishFlush: () => void = () => {}
    const flushing = new Promise<void>((r) => { finishFlush = r })
    let flushStarted = false
    await claimTab('co', {
      onGranted() {},
      onLost({ flush }) {
        if (!flush) return
        flushStarted = true
        return flushing
      },
    })
    expect(holdsTabLock()).toBe(true)
    const handoff = handoffTab()
    for (let i = 0; i < 20 && !flushStarted; i++) await Promise.resolve()
    expect(flushStarted).toBe(true)
    rejectHeld(new DOMException('stolen', 'AbortError'))
    await Promise.resolve()
    finishFlush()
    await handoff
    // The original hold is the only request this tab made. A steal must not queue another.
    expect(calls.filter((c) => !c.steal)).toHaveLength(1)
    expect(holdsTabLock()).toBe(false)
    expect(otherTab.value).toBe(true)
    releaseTabLock()
    expect(calls.filter((c) => !c.steal)).toHaveLength(1)
    vi.unstubAllGlobals()
  })
})
