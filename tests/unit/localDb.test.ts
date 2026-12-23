import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  activateUser, dget, dremove, dset, dwipe, flushLocalDb, idbFlagKey, migrateUser, onLocalDbWrite, resetLocalDbForTests, usingLocalDb,
} from '../../app/utils/localDb'

const mem = new Map<string, string>()
const CAP = 5 * 1024 * 1024
const ORG = 'org1'
const A = 'userA'
const B = 'userB'
const kA = (n: string) => `qm.${ORG}.${A}.${n}`
const kB = (n: string) => `qm.${ORG}.${B}.${n}`

beforeEach(async () => {
  mem.clear()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      // The real browser limit: keys and values at 2 bytes per unit.
      let bytes = (k.length + String(v).length) * 2
      for (const [key, val] of mem) if (key !== k) bytes += (key.length + val.length) * 2
      if (bytes > CAP) throw Object.assign(new Error('full'), { name: 'QuotaExceededError', code: 22 })
      mem.set(k, String(v))
    },
    removeItem: (k: string) => { mem.delete(k) },
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  })
  await resetLocalDbForTests()
  indexedDB = new IDBFactory()
})
afterEach(async () => {
  await resetLocalDbForTests()
  vi.unstubAllGlobals()
})

const seed = () => {
  mem.set(kA('quotes'), JSON.stringify([{ id: 'q1', note: 'hello' }]))
  mem.set(kA('customers'), JSON.stringify([{ id: 'c1' }]))
  mem.set(kA('sync'), JSON.stringify({ synced: {}, base: { quotes: { q1: '{}' } } }))
  mem.set(kA('sync.parked'), '[]')
  mem.set(kA('sync.at'), '2026-01-01T00:00:00.000Z')
  mem.set(kA('syncedFor'), `${A}:owner`)
  mem.set(kB('quotes'), '[{"id":"b1"}]')
}

describe('migration', () => {
  it('moves data, keeps the small flags, and removes the old copy', async () => {
    seed()
    expect(await activateUser(ORG, A)).toBe(true)
    expect(usingLocalDb()).toBe(true)
    expect(dget(kA('quotes'))).toBe(JSON.stringify([{ id: 'q1', note: 'hello' }]))
    expect(dget(kA('sync'))).toContain('"q1"')
    expect(mem.has(kA('quotes'))).toBe(false)
    expect(mem.has(kA('sync'))).toBe(false)
    expect(mem.get(idbFlagKey(ORG, A))).toBe('1')
    expect(mem.get(kA('sync.at'))).toBeTruthy()
    expect(mem.get(kA('syncedFor'))).toBe(`${A}:owner`)
  })

  it('never touches or loads another person\'s keys', async () => {
    seed()
    await activateUser(ORG, A)
    expect(mem.get(kB('quotes'))).toBe('[{"id":"b1"}]')
    expect(dget(kB('quotes'))).toBe('[{"id":"b1"}]') // not served from IndexedDB: falls through to localStorage
    await flushLocalDb()
    await resetLocalDbForTests()
    expect(await activateUser(ORG, B)).toBe(true)
    expect(dget(kA('quotes'))).toBeNull()
  })

  it('is idempotent', async () => {
    seed()
    await activateUser(ORG, A)
    await resetLocalDbForTests()
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toContain('hello')
  })

  for (const stage of ['written', 'verified', 'flagged', 'deleting'] as const) {
    it(`loses nothing when interrupted after "${stage}"`, async () => {
      seed()
      const before = mem.get(kA('quotes'))
      const syncBefore = mem.get(kA('sync'))
      await expect(migrateUser(ORG, A, { hook: (s) => { if (s === stage) throw new Error('crash') } })).rejects.toThrow('crash')
      // Next start: resume.
      await resetLocalDbForTests()
      indexedDB = (indexedDB as IDBFactory) // same database survives the "restart"
      expect(await activateUser(ORG, A)).toBe(true)
      expect(dget(kA('quotes'))).toBe(before)
      expect(dget(kA('sync'))).toBe(syncBefore)
      expect(mem.has(kA('quotes'))).toBe(false)
      expect(mem.get(idbFlagKey(ORG, A))).toBe('1')
    })
  }

  it('before the marker is set, localStorage is still complete', async () => {
    seed()
    await expect(migrateUser(ORG, A, { hook: (s) => { if (s === 'verified') throw new Error('crash') } })).rejects.toThrow()
    expect(mem.get(kA('quotes'))).toBeTruthy()
    expect(mem.has(idbFlagKey(ORG, A))).toBe(false)
  })

  it('an earlier half-written copy never wins over newer localStorage', async () => {
    seed()
    await expect(migrateUser(ORG, A, { hook: (s) => { if (s === 'written') throw new Error('crash') } })).rejects.toThrow()
    mem.set(kA('quotes'), '[{"id":"q2"}]') // edited after the failed attempt
    mem.delete(kA('customers'))
    await resetLocalDbForTests()
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toBe('[{"id":"q2"}]')
    expect(dget(kA('customers'))).toBeNull()
  })

  it('falls back to localStorage when IndexedDB is unavailable and nothing was moved', async () => {
    seed()
    const saved = globalThis.indexedDB
    // @ts-expect-error simulate a browser with no IndexedDB
    delete globalThis.indexedDB
    expect(await activateUser(ORG, A)).toBe(false)
    expect(dget(kA('quotes'))).toContain('hello')
    dset(kA('quotes'), '[]')
    expect(mem.get(kA('quotes'))).toBe('[]')
    globalThis.indexedDB = saved
  })

  it('refuses to start empty over data that was already moved', async () => {
    seed()
    await activateUser(ORG, A)
    await resetLocalDbForTests()
    const saved = globalThis.indexedDB
    // @ts-expect-error simulate IndexedDB going away
    delete globalThis.indexedDB
    await expect(activateUser(ORG, A)).rejects.toThrow()
    globalThis.indexedDB = saved
  })
})

describe('write-behind', () => {
  it('lists and the sync log commit together and survive a restart', async () => {
    await activateUser(ORG, A)
    dset(kA('quotes'), '[1]')
    dset(kA('sync'), '{"v":1}')
    expect(dget(kA('quotes'))).toBe('[1]')
    await flushLocalDb()
    await resetLocalDbForTests()
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toBe('[1]')
    expect(dget(kA('sync'))).toBe('{"v":1}')
  })

  it('the newest value wins and a delete sticks', async () => {
    await activateUser(ORG, A)
    dset(kA('quotes'), '1')
    dset(kA('quotes'), '2')
    dset(kA('jobs'), 'x')
    dremove(kA('jobs'))
    await flushLocalDb()
    await resetLocalDbForTests()
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toBe('2')
    expect(dget(kA('jobs'))).toBeNull()
  })

  it('a timer commits without an explicit flush', async () => {
    await activateUser(ORG, A)
    dset(kA('quotes'), '[7]')
    await new Promise((r) => setTimeout(r, 200))
    await resetLocalDbForTests()
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toBe('[7]')
  })

  it('wipe removes only that person', async () => {
    seed()
    await activateUser(ORG, A)
    await flushLocalDb()
    await dwipe(ORG, A)
    await resetLocalDbForTests()
    mem.delete(idbFlagKey(ORG, A))
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toBeNull()
    expect(mem.get(kB('quotes'))).toBe('[{"id":"b1"}]')
  })

  it('reports a failed commit and keeps the data for the retry', async () => {
    await activateUser(ORG, A)
    const fail = vi.fn()
    const ok = vi.fn()
    onLocalDbWrite({ fail, ok })
    const real = IDBDatabase.prototype.transaction
    let broken = true
    IDBDatabase.prototype.transaction = function (...a: Parameters<typeof real>) {
      if (broken) throw Object.assign(new Error('nope'), { name: 'QuotaExceededError' })
      return real.apply(this, a)
    }
    try {
      dset(kA('quotes'), '[9]')
      await flushLocalDb()
      expect(fail).toHaveBeenCalledOnce()
      broken = false
      await flushLocalDb() // data was kept queued
      await flushLocalDb()
      expect(ok).toHaveBeenCalled()
    } finally { IDBDatabase.prototype.transaction = real }
    await resetLocalDbForTests()
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toBe('[9]')
  })
})

describe('large dataset', () => {
  it('stores well past the 5 MB localStorage cap, and the sync log with it', async () => {
    const big = JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ id: `q${i}`, note: 'x'.repeat(1500) })))
    const log = JSON.stringify({ base: { quotes: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`q${i}`, 'y'.repeat(1500)])) } })
    expect((big.length + log.length) * 2).toBeGreaterThan(CAP)
    // Today's path throws on this data.
    expect(() => localStorage.setItem(kA('quotes'), big + log)).toThrow()

    await activateUser(ORG, A)
    dset(kA('quotes'), big)
    dset(kA('sync'), log)
    await flushLocalDb()
    await resetLocalDbForTests()
    await activateUser(ORG, A)
    expect(dget(kA('quotes'))).toBe(big)
    expect(dget(kA('sync'))).toBe(log)
  })

  it('migrates a device that is already near the cap', async () => {
    mem.set(kA('quotes'), JSON.stringify([{ id: 'q', note: 'z'.repeat(2_300_000) }])) // ~4.6 MB
    mem.set(kA('sync'), '{"synced":{}}')
    await activateUser(ORG, A)
    expect(mem.has(kA('quotes'))).toBe(false)
    dset(kA('sync'), JSON.stringify({ base: 'w'.repeat(2_000_000) })) // would have thrown before
    await flushLocalDb()
    expect(dget(kA('sync'))!.length).toBeGreaterThan(2_000_000)
  })
})
