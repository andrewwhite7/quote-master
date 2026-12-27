import { afterEach, describe, expect, it, vi } from 'vitest'
import { claimTab, confirmStillHolder, handoffTab, holdsTabLock, lockIsHeldOrPending, otherTab, releaseTabLock, useHere } from '../../app/utils/tabLock'

afterEach(() => {
  releaseTabLock()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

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
  })

  it('Use here resumes when this tab already holds the lock but the pause flag is still up', async () => {
    releaseTabLock()
    otherTab.value = true
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    })
    vi.stubGlobal('navigator', {
      locks: {
        query: async () => ({ held: [{ name: 'qm-co', clientId: 'us' }], pending: [] }),
        request(lockName: string, opts: { signal?: AbortSignal } | ((lock: { name: string }) => unknown), cb?: (lock: { name: string }) => unknown) {
          const options = typeof opts === 'function' ? {} : opts
          const callback = (typeof opts === 'function' ? opts : cb)!
          return new Promise((resolve, reject) => {
            options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            let release: () => void = () => {}
            const released = new Promise<void>((r) => { release = r })
            void Promise.resolve(callback({ name: lockName })).then(() => released).then(resolve, reject)
          })
        },
      },
    })
    await claimTab('co', { onGranted() {}, onLost() {} })
    expect(holdsTabLock()).toBe(true)
    otherTab.value = true
    await useHere()
    expect(holdsTabLock()).toBe(true)
    expect(otherTab.value).toBe(false)
  })

  it('Use here after a steal takes the lock from a flushed handoff, not another steal', async () => {
    releaseTabLock()
    otherTab.value = false
    type Waiter = {
      name: string
      steal: boolean
      signal?: AbortSignal
      grant: () => void
      reject: (e: unknown) => void
    }
    const requested: Waiter[] = []
    let holder: Waiter | null = null
    const waiting: Waiter[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    })
    vi.stubGlobal('navigator', {
      locks: {
        query: async () => ({ held: holder ? [{ name: holder.name, clientId: 'us' }] : [], pending: [] }),
        request(lockName: string, opts: { steal?: boolean, signal?: AbortSignal } | ((lock: { name: string }) => unknown), cb?: (lock: { name: string }) => unknown) {
          const options = typeof opts === 'function' ? {} : opts
          const callback = (typeof opts === 'function' ? opts : cb)!
          return new Promise((resolve, reject) => {
            const waiter: Waiter = {
              name: lockName,
              steal: !!options.steal,
              signal: options.signal,
              reject,
              grant() {
                holder = waiter
                let release: () => void = () => {}
                const released = new Promise<void>((r) => { release = r })
                void Promise.resolve(callback({ name: lockName })).then(() => released).then(resolve, reject)
                void release
              },
            }
            requested.push(waiter)
            if (options.signal?.aborted) {
              reject(new DOMException('aborted', 'AbortError'))
              return
            }
            options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            if (waiter.steal) {
              holder?.reject(new DOMException('stolen', 'AbortError'))
              waiter.grant()
              return
            }
            if (!holder) waiter.grant()
            else waiting.push(waiter)
          })
        },
      },
    })
    const heard = new BroadcastChannel('qm-tabs')
    heard.onmessage = (e) => {
      if (e.data?.type !== 'release') return
      // The holder flushes and steps aside. The oldest waiter, not the holder, is granted.
      holder = null
      waiting.shift()?.grant()
    }
    let grants = 0
    await claimTab('co', {
      onGranted() { grants++ },
      onLost() {},
    })
    expect(grants).toBe(1)
    expect(holdsTabLock()).toBe(true)
    const held = requested[0]!
    held.reject(new DOMException('stolen', 'AbortError'))
    holder = { name: 'qm-co', steal: false, grant() {}, reject() {} }
    await Promise.resolve()
    expect(holdsTabLock()).toBe(false)
    const before = requested.length
    const using = useHere()
    for (let i = 0; i < 30 && grants < 2; i++) await new Promise((r) => setTimeout(r, 10))
    await using
    expect(requested.slice(before).some((r) => r.steal)).toBe(false)
    expect(grants).toBe(2)
    expect(holdsTabLock()).toBe(true)
    heard.close()
  })

  it('resume after a silent steal does not keep the lock or write', async () => {
    releaseTabLock()
    otherTab.value = false
    const writes: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: (k: string) => { writes.push(k) },
      removeItem: () => {},
    })
    let client = 'us'
    vi.stubGlobal('navigator', {
      locks: {
        query: async () => ({ held: [{ name: 'qm-resume', clientId: client }], pending: [] }),
        request(lockName: string, opts: { signal?: AbortSignal } | ((lock: { name: string }) => unknown), cb?: (lock: { name: string }) => unknown) {
          const options = typeof opts === 'function' ? {} : opts
          const callback = (typeof opts === 'function' ? opts : cb)!
          return new Promise((resolve, reject) => {
            options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            let release: () => void = () => {}
            const released = new Promise<void>((r) => { release = r })
            void Promise.resolve(callback({ name: lockName })).then(() => released).then(resolve, reject)
            void release
          })
        },
      },
    })
    let ran = false
    let flush: boolean | null = null
    await claimTab('resume', {
      onGranted() {},
      onLost(reason) { flush = reason.flush },
    })
    await new Promise((r) => setTimeout(r, 0))
    client = 'other'
    const owns = await confirmStillHolder()
    if (owns) ran = true
    expect(owns).toBe(false)
    expect(ran).toBe(false)
    expect(flush).toBe(false)
    expect(holdsTabLock()).toBe(false)
    expect(otherTab.value).toBe(true)
    expect(writes.filter((k) => k.includes('.sync'))).toEqual([])
  })

  it('a lock query that never returns is treated as lost', async () => {
    releaseTabLock()
    otherTab.value = false
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    })
    let hang = false
    vi.stubGlobal('navigator', {
      locks: {
        query: () => hang ? new Promise(() => {}) : Promise.resolve({ held: [{ name: 'qm-slow', clientId: 'us' }], pending: [] }),
        request(lockName: string, opts: { signal?: AbortSignal } | ((lock: { name: string }) => unknown), cb?: (lock: { name: string }) => unknown) {
          const options = typeof opts === 'function' ? {} : opts
          const callback = (typeof opts === 'function' ? opts : cb)!
          return new Promise((resolve, reject) => {
            options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            let release: () => void = () => {}
            const released = new Promise<void>((r) => { release = r })
            void Promise.resolve(callback({ name: lockName })).then(() => released).then(resolve, reject)
            void release
          })
        },
      },
    })
    let flush: boolean | null = null
    await claimTab('slow', {
      onGranted() {},
      onLost(reason) { flush = reason.flush },
    })
    await new Promise((r) => setTimeout(r, 0))
    hang = true
    vi.useFakeTimers()
    const answer = confirmStillHolder()
    await vi.advanceTimersByTimeAsync(999)
    expect(holdsTabLock()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await expect(answer).resolves.toBe(false)
    expect(holdsTabLock()).toBe(false)
    expect(otherTab.value).toBe(true)
    expect(flush).toBe(false)
  })
})
