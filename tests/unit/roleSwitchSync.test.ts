import { reactive } from 'vue'
import { afterAll, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { warrantyIdForJob } from '../../app/utils/warranty'
import { Sync, type SyncState } from '../../app/utils/sync'

// #106: unsynced tech edits (prices stripped) must not go up the owner path
// after the same account becomes an owner.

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

function query(result: () => { data: unknown, error: null }) {
  const b: Record<string, unknown> = {}
  const self = () => b
  for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => self()
  b.single = () => Promise.resolve(result())
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}

const quote = (price: number, status: string) => ({
  id: 'q1', number: 7, status, customer: { name: 'Pat' }, options: [{ id: 'o1', items: [{ id: 'l1', name: 'Spring', qty: 1, price }] }],
})
const job = (price: number, assigneeId: string, status: string) => ({
  id: 'j1', status, assigneeId, items: [{ id: 'l1', name: 'Spring', qty: 1, price }],
})
const emptySynced = { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }

type Row = { id: string, data: unknown, deleted: boolean, updated_at: string, rev: number }
async function scenario(opts: { table: 'jobs' | 'quotes', local: unknown[], syncedItem?: unknown, rev?: number, server: Row[], afterInit?: (s: SyncState) => void, reactive?: boolean }) {
  store.clear()
  const metaKey = 'qm.org.sync'
  const probe = new Sync({} as SupabaseClient, 'org', false, { quotes: [], jobs: [], invoices: [], catalog: [], templates: [], customers: [], equipment: [], photos: [], warranties: [], activity: {}, settings: {} } as unknown as SyncState, 'probe', () => {})
  const fpOf = (probe as unknown as { fpOf: (x: unknown) => string }).fpOf.bind(probe)
  const id = (opts.local[0] as { id: string }).id
  store.set(metaKey, JSON.stringify({
    first: false, lastPull: { jobs: 'x', quotes: 'x', invoices: 'x' }, rev: opts.rev == null ? {} : { [opts.table]: { [id]: opts.rev } }, role: 'tech',
    synced: { ...emptySynced, [opts.table]: opts.syncedItem ? { [id]: fpOf(opts.syncedItem) } : {} }, settings: '',
  }))
  const plain = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
    [opts.table]: opts.local,
  } as unknown as SyncState
  const state = opts.reactive ? reactive(plain) : plain
  const upserts: unknown[] = []
  const db = {
    from(table: string) {
      if (table === 'organizations') {
        return {
          select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })),
          update: () => query(() => ({ data: null, error: null })),
        }
      }
      return {
        select: () => query(() => ({ data: table === opts.table ? opts.server : [], error: null })),
        upsert: (rows: unknown) => { if (table === opts.table) upserts.push(rows); return query(() => ({ data: [], error: null })) },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
  const notes: string[] = []
  const sync = new Sync(db, 'org', true, state, metaKey, () => {}, () => {}, () => true, () => {}, (m) => notes.push(m))
  opts.afterInit?.(state)
  await sync.run()
  return { state, upserts, notes, meta: JSON.parse(store.get(metaKey)!), parked: JSON.parse(store.get(metaKey + '.parked') || '[]') as Array<{ data: unknown }> }
}
const srv = (data: unknown, rev = 5, deleted = false): Row => ({ id: (data as { id: string }).id, data, deleted, updated_at: '2026-12-07T00:00:00Z', rev })

describe('role switch with unsynced tech edits', () => {
  it('job: never uploads the tech copy, takes the server copy, parks the discarded one, says so once', async () => {
    const r = await scenario({ table: 'jobs', local: [job(0, '', 'completed')], syncedItem: job(0, '', 'scheduled'), rev: 3, server: [srv(job(500, 'other-tech', 'scheduled'))] })
    expect(r.upserts).toEqual([])
    expect(r.state.jobs[0]!.items[0]!.price).toBe(500)
    expect(r.state.jobs[0]!.assigneeId).toBe('other-tech')
    expect(r.state.jobs[0]!.status).toBe('scheduled')
    expect(r.notes.length).toBe(1)
    expect(r.notes[0]).toMatch(/Job/)
    expect(r.meta.techCaptured.jobs).toEqual([])
    expect(r.parked.length).toBe(1)
    expect((r.parked[0]!.data as { status: string }).status).toBe('completed')
  })

  it('works when the store state is a Vue reactive proxy (structuredClone would throw)', async () => {
    const r = await scenario({ table: 'jobs', local: [job(0, '', 'completed')], syncedItem: job(0, '', 'scheduled'), rev: 3, server: [srv(job(500, 'other-tech', 'scheduled'))], reactive: true })
    expect(r.upserts).toEqual([])
    expect(r.state.jobs[0]!.items[0]!.price).toBe(500)
    expect(r.state.jobs[0]!.status).toBe('scheduled')
    expect(r.parked.length).toBe(1)
    expect((r.parked[0]!.data as { status: string }).status).toBe('completed')
    expect(r.notes.length).toBe(1)
  })

  it('quote: same treatment, and the toast names the quote', async () => {
    const r = await scenario({ table: 'quotes', local: [quote(0, 'accepted')], syncedItem: quote(0, 'sent'), rev: 2, server: [srv(quote(500, 'sent'))] })
    expect(r.upserts).toEqual([])
    expect((r.state.quotes[0] as unknown as ReturnType<typeof quote>).options[0]!.items[0]!.price).toBe(500)
    expect(r.notes.length).toBe(1)
    expect(r.notes[0]).toMatch(/Quote 7 for Pat/)
  })

  it('untouched sanitized copy is replaced by the server row (full re-pull)', async () => {
    const synced = job(0, '', 'scheduled')
    const r = await scenario({ table: 'jobs', local: [{ ...synced }], syncedItem: synced, rev: 3, server: [srv(job(500, 'other-tech', 'scheduled'))] })
    expect(r.state.jobs[0]!.items[0]!.price).toBe(500)
    expect(r.notes).toEqual([])
  })

  it('a record the tech created offline is not tagged and goes up the owner path', async () => {
    const r = await scenario({ table: 'jobs', local: [job(0, '', 'scheduled')], server: [] })
    expect(r.meta.techCaptured.jobs).toEqual([])
    expect(r.upserts.length).toBeGreaterThan(0)
    const sent = (r.upserts.flat() as Array<{ id: string, rev: number, data: ReturnType<typeof job> }>)
    expect(new Set(sent.map((x) => x.id))).toEqual(new Set(['j1']))
    expect(sent[0]!.rev).toBe(0)
    expect(sent[0]!.data.status).toBe('scheduled')
    expect(sent[0]!.data.items[0]!.qty).toBe(1)
    expect(r.notes).toEqual([])
  })

  it('says the office deleted it when the server row is deleted', async () => {
    const r = await scenario({ table: 'jobs', local: [job(0, '', 'completed')], syncedItem: job(0, '', 'scheduled'), rev: 3, server: [srv(job(500, '', 'scheduled'), 6, true)] })
    expect(r.notes.length).toBe(1)
    expect(r.notes[0]).toMatch(/deleted/)
    expect(r.notes[0]).not.toMatch(/office copy was kept/)
  })

  it('an owner edit to an untouched sanitized job before the pull lands is never uploaded', async () => {
    const synced = job(0, '', 'scheduled')
    const r = await scenario({
      table: 'jobs', local: [{ ...synced }], syncedItem: synced, rev: 3, server: [srv(job(500, 'other-tech', 'scheduled'))],
      afterInit: (st) => { st.jobs[0]!.status = 'completed' },
    })
    expect(r.upserts).toEqual([])
    expect(r.state.jobs[0]!.items[0]!.price).toBe(500)
    expect(r.meta.refresh).toBeUndefined()
    expect(r.parked.length).toBe(1)
    expect(r.notes.length).toBe(1)
  })

  it('push skips a refresh-pending table when the pull cannot run', async () => {
    const synced = job(0, '', 'scheduled')
    store.clear()
    const probe = new Sync({} as SupabaseClient, 'org', false, { quotes: [], jobs: [], invoices: [], catalog: [], templates: [], customers: [], equipment: [], photos: [], warranties: [], activity: {}, settings: {} } as unknown as SyncState, 'probe', () => {})
    const fpOf = (probe as unknown as { fpOf: (x: unknown) => string }).fpOf.bind(probe)
    store.set('qm.org.sync', JSON.stringify({ first: false, lastPull: {}, rev: { jobs: { j1: 3 } }, role: 'manager', refresh: ['jobs'], synced: { ...emptySynced, jobs: { j1: fpOf(synced) } }, settings: '' }))
    const state = { quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [{ ...synced, status: 'completed' }], invoices: [], equipment: [], photos: [], warranties: [], settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 } } as unknown as SyncState
    const sent: unknown[] = []
    const db = { from: () => ({ upsert: (x: unknown) => { sent.push(x); return query(() => ({ data: [], error: null })) }, update: () => query(() => ({ data: null, error: null })) }) } as unknown as SupabaseClient
    const sync = new Sync(db, 'org', true, state, 'qm.org.sync', () => {}, () => {}, () => true)
    await (sync as unknown as { push: () => Promise<void> }).push()
    expect(sent).toEqual([])
  })

  it('rolls back the warranty a dropped completed job generated and un-supersedes older coverage', async () => {
    const r = await scenario({
      table: 'jobs', local: [job(0, '', 'completed')], syncedItem: job(0, '', 'scheduled'), rev: 3, server: [srv(job(500, 'other-tech', 'scheduled'))],
      afterInit: (s) => {
        s.warranties = [
          { id: warrantyIdForJob('j1'), components: [] },
          { id: 'w_older', components: [{ supersededAt: '2026-12-07T00:00:00Z', supersededByJobId: 'j1' }] },
        ] as unknown as SyncState['warranties']
      },
    })
    expect(r.upserts).toEqual([])
    expect(r.state.jobs[0]!.status).toBe('scheduled')
    expect(r.state.warranties.map((w) => w.id)).toEqual(['w_older'])
    expect(r.state.warranties[0]!.components[0]).toEqual({})
  })
})
