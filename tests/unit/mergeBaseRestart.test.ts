import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { resetWriteGate } from '../../app/utils/writeGate'

// Device A edits a quote offline, the app restarts, and device B saves a
// different field of the same quote before A syncs. The merge base must
// survive the restart, or A's first upload sends its copy whole and wipes B's edit.

const mem = new Map<string, string>()
let current: Sync | null = null

afterEach(() => {
  current?.stop()
  current = null
  resetWriteGate()
  mem.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Row = { id: string, data: Record<string, unknown>, deleted: boolean, updated_at: string, rev: number, number: number }

function install() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: () => null,
    length: 0,
  })
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('window', {})
}

/** A one-table server with the same revision rule as the real one: an upload based on an older revision is skipped. */
function server(rows: Map<string, Row>, uploads: Record<string, unknown>[][]) {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {}
      let mode: 'read' | 'upsert' = 'read'
      let sent: Array<{ id: string, data: Record<string, unknown>, rev: number, number: number }> = []
      for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'abortSignal']) b[m] = () => b
      b.upsert = (list: typeof sent) => { mode = 'upsert'; sent = list; return b }
      b.single = () => Promise.resolve({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (table !== 'quotes') return Promise.resolve({ data: [], error: null }).then(res, rej)
        if (mode === 'read') return Promise.resolve({ data: [...rows.values()].map((r) => structuredClone(r)), error: null }).then(res, rej)
        uploads.push(sent.map((x) => structuredClone(x.data)))
        const saved: unknown[] = []
        for (const x of sent) {
          const cur = rows.get(x.id)
          if (cur && x.rev < cur.rev) continue
          const row: Row = { id: x.id, data: structuredClone(x.data), deleted: false, updated_at: new Date().toISOString(), rev: (cur?.rev ?? 0) + 1, number: x.number }
          rows.set(x.id, row)
          saved.push({ id: row.id, number: row.number, data: row.data, rev: row.rev })
        }
        return Promise.resolve({ data: saved, error: null }).then(res, rej)
      }
      return b
    },
    rpc: () => ({ abortSignal: () => Promise.resolve({ data: [], error: null }) }),
  } as unknown as SupabaseClient
}

function state(quotes: unknown[]): SyncState {
  return {
    quotes, activity: {}, customers: [], catalog: [], templates: [],
    jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
  } as unknown as SyncState
}

function open(db: SupabaseClient, s: SyncState) {
  resetWriteGate()
  current = new Sync(db, 'z', true, s, 'qm.z.sync', () => {}, () => {}, () => true)
  return current
}

describe('merge base survives an app restart', () => {
  it('first upload after a restart merges with another device’s concurrent edit', async () => {
    install()
    vi.useFakeTimers()
    const rows = new Map<string, Row>()
    const uploads: Record<string, unknown>[][] = []
    const q = { id: 'q1', createdAt: '2026-12-06T00:00:00.000Z', note: '', phone: '111' }
    rows.set('q1', { id: 'q1', data: { ...q }, deleted: false, updated_at: new Date().toISOString(), rev: 1, number: 1 })
    const db = server(rows, uploads)

    // Device A syncs, then edits with no signal: the edit is saved on the device only.
    const a = state([])
    open(db, a)
    await current!.run()
    expect(a.quotes).toHaveLength(1)
    ;(a.quotes[0] as unknown as { phone: string }).phone = '222'
    current!.changed()
    current!.stop()
    const onDisk = JSON.parse(JSON.stringify(a.quotes))
    expect(JSON.parse(mem.get('qm.z.sync')!).base.quotes.q1).toBeTypeOf('string')

    // Device B saves a different field in the meantime.
    const cur = rows.get('q1')!
    rows.set('q1', { ...cur, data: { ...cur.data, note: 'from B' }, rev: 2, updated_at: new Date().toISOString() })

    // A restarts: new Sync, lists read back from storage, nothing in memory.
    const restarted = state(onDisk)
    open(db, restarted)
    await current!.run()

    const final = rows.get('q1')!.data
    expect(final.phone).toBe('222')
    expect(final.note).toBe('from B')
    expect((restarted.quotes[0] as unknown as { note: string }).note).toBe('from B')
  })

  it('a clean pulled quote has no saved base; an unuploaded edit does', async () => {
    install()
    vi.useFakeTimers()
    const rows = new Map<string, Row>()
    rows.set('q1', { id: 'q1', data: { id: 'q1', phone: '111' }, deleted: false, updated_at: new Date().toISOString(), rev: 1, number: 1 })
    const a = state([])
    open(server(rows, []), a)
    await current!.run()
    expect(a.quotes).toHaveLength(1)
    expect(JSON.parse(mem.get('qm.z.sync')!).base?.quotes?.q1).toBeUndefined()

    ;(a.quotes[0] as unknown as { phone: string }).phone = '222'
    current!.changed()
    expect(JSON.parse(mem.get('qm.z.sync')!).base.quotes.q1).toBeTypeOf('string')
  })

  it('a full storage does not throw and keeps the edit pending', async () => {
    install()
    vi.useFakeTimers()
    const rows = new Map<string, Row>()
    rows.set('q1', { id: 'q1', data: { id: 'q1', phone: '111' }, deleted: false, updated_at: new Date().toISOString(), rev: 1, number: 1 })
    const a = state([])
    open(server(rows, []), a)
    await current!.run()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: () => { throw new DOMException('full', 'QuotaExceededError') },
      removeItem: (k: string) => { mem.delete(k) },
      clear: () => mem.clear(), key: () => null, length: 0,
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    ;(a.quotes[0] as unknown as { phone: string }).phone = '222'
    expect(() => current!.changed()).not.toThrow()
    expect(current!.status.pending).toBe(1)
  })

  it('a log written before bases existed still loads and saves a base for a dirty record', async () => {
    install()
    vi.useFakeTimers()
    const rows = new Map<string, Row>()
    rows.set('q1', { id: 'q1', data: { id: 'q1', phone: '111' }, deleted: false, updated_at: new Date().toISOString(), rev: 1, number: 1 })
    mem.set('qm.z.sync', JSON.stringify({
      first: false, lastPull: {}, rev: { quotes: { q1: 1 } }, settings: '',
      synced: { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {} },
    }))
    // The local copy differs from anything synced, so it is a dirty record.
    const s = state([{ id: 'q1', phone: '222' }])
    open(server(rows, []), s)
    // Loaded state: the old log has no base, and the dirty record has none to rebuild.
    expect(current!.status.pending).toBe(1)
    current!.changed()
    // Saved before any upload, while q1 is still dirty. No stored base, so none is written.
    expect(JSON.parse(mem.get('qm.z.sync')!).base).toEqual({})
    await current!.run()
    expect(JSON.parse(mem.get('qm.z.sync')!).base).toBeTypeOf('object')
  })

  it('a record that was clean at restart still merges when edited after it', async () => {
    install()
    vi.useFakeTimers()
    const rows = new Map<string, Row>()
    const uploads: Record<string, unknown>[][] = []
    rows.set('q1', { id: 'q1', data: { id: 'q1', note: '', phone: '111' }, deleted: false, updated_at: new Date().toISOString(), rev: 1, number: 1 })
    const db = server(rows, uploads)

    // A pulls q1 and closes with it clean: no base is stored.
    const a = state([])
    open(db, a)
    await current!.run()
    current!.stop()
    expect(JSON.parse(mem.get('qm.z.sync')!).base?.quotes?.q1).toBeUndefined()
    const onDisk = JSON.parse(JSON.stringify(a.quotes))

    // A reopens and edits q1 offline.
    const restarted = state(onDisk)
    open(db, restarted)
    ;(restarted.quotes[0] as unknown as { phone: string }).phone = '222'

    // B edits another field meanwhile.
    const cur = rows.get('q1')!
    rows.set('q1', { ...cur, data: { ...cur.data, note: 'from B' }, rev: 2, updated_at: new Date().toISOString() })

    current!.changed()
    await current!.run()

    const final = rows.get('q1')!.data
    expect(final.phone).toBe('222')
    expect(final.note).toBe('from B')
  })
})
