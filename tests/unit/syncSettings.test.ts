import { afterAll, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, changedKeys, withoutKeys, withoutKept, type SyncState } from '../../app/utils/sync'

const store = new Map<string, string>()
const memory = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
  key: () => null,
  length: 0,
}
const prevNav = globalThis.navigator
const prevLS = globalThis.localStorage
Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true })
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
afterAll(() => {
  Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: prevLS, configurable: true })
})

describe('settings race helpers', () => {
  it('changedKeys lists added, removed and changed keys', () => {
    const before = { businessName: 'A', brandColor: '#111' } as never
    const now = { businessName: 'A', brandColor: '#222', logo: 'x' } as never
    expect(changedKeys(before, now).sort()).toEqual(['brandColor', 'logo'])
    expect(changedKeys(now, before).sort()).toEqual(['brandColor', 'logo'])
    expect(changedKeys(before, before)).toEqual([])
  })
  it('withoutKeys drops keys without mutating', () => {
    const o = { a: 1, b: 2 }
    expect(withoutKeys(o, ['a'])).toEqual({ b: 2 })
    expect(o).toEqual({ a: 1, b: 2 })
  })
  it('withoutKept restores before values and removes keys that were absent', () => {
    const before = { brandColor: '#111' } as never
    const now = { brandColor: '#222', logo: 'x', businessName: 'B' } as never
    expect(withoutKept(now, before, ['brandColor', 'logo'])).toEqual({ brandColor: '#111', businessName: 'B' })
  })
})

function query(result: () => { data: unknown, error: null }, onRun?: () => void) {
  const b: Record<string, unknown> = {}
  const self = () => b
  for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'in', 'abortSignal']) b[m] = () => self()
  b.single = () => { onRun?.(); return Promise.resolve(result()) }
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}

function setup(canManage: boolean, editDuringPull = true) {
  store.clear()
  const metaKey = `qm.settings.${canManage}`
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [],
    jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', brandColor: '#111111', nextNumber: 1, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const pushed: Array<Record<string, unknown>> = []
  const db = {
    from(table: string) {
      if (table === 'organizations') {
        return {
          // The edit lands while the org request is in flight.
          select: () => query(
            () => ({ data: { settings: { businessName: 'Remote', brandColor: '#999999' }, next_quote_number: 1, next_invoice_number: 1 }, error: null }),
            () => { if (!editDuringPull) return; (state.settings as unknown as Record<string, unknown>).brandColor = '#abcdef'; (state.settings as unknown as Record<string, unknown>).logo = 'data:logo' },
          ),
          update: (v: { settings: Record<string, unknown> }) => { pushed.push(v.settings); return query(() => ({ data: null, error: null })) },
        }
      }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: () => query(() => ({ data: [], error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
  } as unknown as SupabaseClient
  return { sync: new Sync(db, 'org', canManage, state, metaKey, () => {}, () => {}), state, pushed }
}

describe('first-sync pull keeps settings edited in flight', () => {
  it('owner: keeps local brand/logo, takes other remote keys, and pushes the kept edits', async () => {
    const { sync, state, pushed } = setup(true)
    try {
      expect(sync.status.settingsReady).toBe(false)
      await sync.run()
      expect(sync.status.settingsReady).toBe(true)
      const s = state.settings as unknown as Record<string, unknown>
      expect(s.brandColor).toBe('#abcdef')
      expect(s.logo).toBe('data:logo')
      expect(s.businessName).toBe('Remote')
      expect(pushed.length).toBeGreaterThan(0)
      expect(pushed.at(-1)).toMatchObject({ brandColor: '#abcdef', logo: 'data:logo', businessName: 'Remote' })
    } finally { sync.stop() }
  })
  it('non-manager: remote wins and nothing is pushed', async () => {
    const { sync, state, pushed } = setup(false)
    try {
      await sync.run()
      expect((state.settings as unknown as Record<string, unknown>).brandColor).toBe('#999999')
      expect(pushed).toEqual([])
    } finally { sync.stop() }
  })
})

it('schedules a logo-only edit without another dirty row', async () => {
  vi.useFakeTimers()
  const { sync, state, pushed } = setup(true, false)
  try {
    await sync.run()
    expect(sync.status.pending).toBe(0)
    state.settings.logo = 'https://example.test/qa.png'
    sync.changed()
    expect(sync.status.settingsPending).toBe(true)
    expect(sync.status.pending).toBe(1)
    await vi.advanceTimersByTimeAsync(1200)
    expect(pushed.at(-1)?.logo).toBe(state.settings.logo)
    expect(sync.status.settingsPending).toBe(false)
  } finally {
    sync.stop()
    vi.useRealTimers()
  }
})
