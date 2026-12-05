import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import type { Settings, WarrantyClaim, WarrantyRecord } from '../../app/utils/types'

// Warranties carry a server revision like quotes/jobs/invoices: an upload
// based on an older copy is refused by the server (a0_check_rev / the tech
// upsert functions), and the sync engine must download the newer copy,
// rebase this device's changes on top, and upload again — neither edit is
// lost. This fake server mirrors the trigger's rule: an update whose rev
// differs from the stored rev is skipped (the row is left out of the
// reply); an insert or a matching rev saves and bumps the revision.

vi.stubGlobal('navigator', { onLine: true })
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

interface Row { id: string, data: unknown, deleted: boolean, updated_at: string, rev: number, number?: number }

class FakeServer {
  tables = new Map<string, Map<string, Row>>()
  skipped = 0
  upserts = 0
  /** Fires once, just before the next upsert is processed (a save landing between pull and push). */
  beforeUpsert: (() => void) | null = null
  private tick = 0
  private stamp() { return new Date(Date.UTC(2026, 11, 4, 0, 0, this.tick++)).toISOString() }

  put(table: string, id: string, data: unknown, rev: number) {
    const t = this.tables.get(table) ?? new Map()
    this.tables.set(table, t)
    t.set(id, { id, data: structuredClone(data), deleted: false, updated_at: this.stamp(), rev })
  }
  get(table: string, id: string) { return this.tables.get(table)?.get(id) }

  private applyUpsert(table: string, rows: Array<{ id: string, data: unknown, rev?: number }>): Row[] {
    if (this.beforeUpsert) { const f = this.beforeUpsert; this.beforeUpsert = null; f() }
    this.upserts++
    const t = this.tables.get(table) ?? new Map()
    this.tables.set(table, t)
    const saved: Row[] = []
    for (const row of rows) {
      const existing = t.get(row.id)
      if (existing && row.rev !== undefined && row.rev !== existing.rev) { this.skipped++; continue }
      const next: Row = {
        id: row.id, data: structuredClone(row.data), deleted: false,
        updated_at: this.stamp(), rev: existing ? existing.rev + 1 : (row.rev ?? 0),
      }
      t.set(row.id, next)
      saved.push(next)
    }
    return saved
  }

  client(): SupabaseClient {
    const server = this
    const makeQuery = (table: string) => {
      let mode: 'select' | 'upsert' | 'update' = 'select'
      let upsertRows: Array<{ id: string, data: unknown, rev?: number }> = []
      let gteValue: string | null = null
      let updatePayload: Record<string, unknown> | null = null
      let inIds: string[] | null = null
      const exec = () => {
        if (table === 'organizations') {
          return { data: mode === 'select' ? { settings: {}, next_quote_number: 1001, next_invoice_number: 1001 } : null, error: null }
        }
        if (mode === 'upsert') {
          const saved = server.applyUpsert(table, upsertRows)
          return { data: saved.map((r) => ({ id: r.id, rev: r.rev })), error: null }
        }
        if (mode === 'update') {
          // A direct table update (the office soft-delete path): apply the
          // payload to the rows the .in() named, like the real update would.
          const t = server.tables.get(table)
          if (t && updatePayload) {
            for (const row of t.values()) {
              if (inIds && !inIds.includes(row.id)) continue
              Object.assign(row, updatePayload)
              row.updated_at = server.stamp()
            }
          }
          return { data: null, error: null }
        }
        const rows = [...(server.tables.get(table)?.values() ?? [])]
          .filter((r) => !gteValue || r.updated_at >= gteValue)
          .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
          .map((r) => ({ org_id: 'org-1', id: r.id, data: structuredClone(r.data), deleted: r.deleted, updated_at: r.updated_at, rev: r.rev }))
        return { data: rows, error: null }
      }
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        gte: (_col: string, v: string) => { gteValue = v; return q },
        order: () => q,
        limit: () => q,
        in: (_col: string, ids: string[]) => { inIds = ids; return q },
        abortSignal: () => q,
        upsert: (rows: Array<{ id: string, data: unknown, rev?: number }>) => { mode = 'upsert'; upsertRows = rows; return q },
        update: (payload: Record<string, unknown>) => { mode = 'update'; updatePayload = payload; return q },
        single: async () => exec(),
        then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => Promise.resolve(exec()).then(onF, onR),
      }
      return q
    }
    return {
      from: (table: string) => makeQuery(table),
      // Supabase's rpc() returns a thenable with .abortSignal(); a plain
      // promise would throw in the tech pull branches that call it.
      rpc: () => {
        const result = Promise.resolve({ data: [], error: null })
        return Object.assign(result, { abortSignal: () => result })
      },
    } as unknown as SupabaseClient
  }
}

const record = (notes: string): WarrantyRecord => ({
  id: 'w_1', source: 'job', jobId: 'job-1',
  customer: { name: 'Test Person', phone: '', email: '', address: '' },
  serviceAddress: '1 Main St', startDate: '2026-12-01',
  components: [], claims: [], notes,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
})
const claim: WarrantyClaim = { id: 'cl-1', at: '2026-12-04T10:00:00.000Z', byUserId: 'u-tech', byName: 'Tech', note: 'Spring snapped', componentKeys: ['springs'] }

const emptyState = (): SyncState => ({
  quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], invoices: [],
  equipment: [], photos: [], warranties: [],
  settings: { nextNumber: 1001, nextInvoiceNumber: 1001 } as Settings,
})

describe('warranty revisions in sync', () => {
  it('a stale-based upload is refused, rebased onto the newer copy, and saved — both edits survive', async () => {
    const server = new FakeServer()
    server.put('warranties', 'w_1', record('original'), 0)
    const state = emptyState()
    const sync = new Sync(server.client(), 'org-1', true, state, 'test-meta-rev', () => {}, () => {})
    await sync.run()
    expect(state.warranties).toHaveLength(1)
    expect(state.warranties[0]!.notes).toBe('original')

    // The office edits the record on another device (rev 0 -> 1), landing
    // between this device's pull and its push.
    server.beforeUpsert = () => server.put('warranties', 'w_1', record('office edit'), 1)
    // This device, still based on rev 0, logs a claim offline.
    state.warranties[0]!.claims.push(claim)
    await sync.run()

    expect(server.skipped).toBe(1) // the stale upload was refused, not applied
    const final = server.get('warranties', 'w_1')!
    expect(final.rev).toBe(2)
    expect((final.data as WarrantyRecord).notes).toBe('office edit') // their edit kept
    expect((final.data as WarrantyRecord).claims.map((c) => c.id)).toEqual(['cl-1']) // our claim kept
    expect(state.warranties[0]!.notes).toBe('office edit')
    expect(state.warranties[0]!.claims.map((c) => c.id)).toEqual(['cl-1'])
  })

  it('a clean record is not re-uploaded on later syncs', async () => {
    const server = new FakeServer()
    server.put('warranties', 'w_1', record('original'), 0)
    const state = emptyState()
    const sync = new Sync(server.client(), 'org-1', true, state, 'test-meta-clean', () => {}, () => {})
    await sync.run()
    const afterFirst = server.upserts
    await sync.run()
    await sync.run()
    expect(server.upserts).toBe(afterFirst)
    expect(server.skipped).toBe(0)
  })

  it('a tech device that loses a record sends no deletion and downloads it again', async () => {
    const server = new FakeServer()
    server.put('warranties', 'w_1', record('original'), 0)
    const state = emptyState()
    const client = server.client()
    const rpcNames: string[] = []
    const rawRpc = (client as unknown as { rpc: (name: string) => unknown }).rpc
    ;(client as unknown as { rpc: (name: string) => unknown }).rpc = (name: string) => {
      rpcNames.push(name)
      return rawRpc(name)
    }
    const sync = new Sync(client, 'org-1', false, state, 'test-meta-tech-loss', () => {}, () => {})
    await sync.run()
    expect(state.warranties).toHaveLength(1)

    // The record vanishes locally (lost device data — the app gives techs
    // no way to delete a warranty record, and voiding is office-only).
    state.warranties.splice(0)
    await sync.run()

    expect(rpcNames).not.toContain('tech_delete_warranties') // no delete path exists any more
    expect(server.get('warranties', 'w_1')!.deleted).toBe(false) // server copy untouched
    expect(state.warranties).toHaveLength(1) // downloaded again on the same run
    expect(state.warranties[0]!.notes).toBe('original')
  })

  it('an office device still soft-deletes a removed record on the server', async () => {
    const server = new FakeServer()
    server.put('warranties', 'w_1', record('original'), 0)
    const state = emptyState()
    const sync = new Sync(server.client(), 'org-1', true, state, 'test-meta-office-del', () => {}, () => {})
    await sync.run()
    expect(state.warranties).toHaveLength(1)
    state.warranties.splice(0)
    await sync.run()
    expect(server.get('warranties', 'w_1')!.deleted).toBe(true)
  })
})
