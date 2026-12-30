import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import type { CatalogItem, Job, LineItem, Quote, QuoteOption, Settings, WarrantyClaim, WarrantyComponent, WarrantyRecord } from '../../app/utils/types'
import { ensureWarrantyRecord, planWarrantyBackfill, supersedeComponents } from '../../app/utils/warranty'
import { seedCatalog } from '../../app/utils/seed'
import { syncChipFor } from '../../app/utils/syncChip'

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
  techJobRows: Row[] = []
  skipped = 0
  upserts = 0
  /** New warranty inserts come back 42501, the way a permanent server refusal does. */
  refuseInserts = false
  /** Every tech warranty write comes back 42501, existing records included. */
  refuseAll = false
  /** One-row warranty pulls fail, like an office copy that cannot be fetched. */
  failOnePull = false
  /** Each warranties select: a full table, an incremental pull, or one row. */
  warrantyPulls: Array<'full' | 'since' | 'one'> = []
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

  /**
   * Mirrors tech_upsert_warranty's merge and supersede. Term enforcement
   * for a brand-new record (rebuilt from the job) is the SQL function,
   * covered in warrantySql.test.ts — this fake keeps an honestly generated
   * record so the sync supersede path can be exercised without Postgres.
   * An existing record appends claims, fills a missing visit link, and
   * refuses a claim outcome instead of dropping it.
   */
  applyTechWarrantyUpsert(args: Record<string, unknown>): { data: Array<{ id: string, rev: number }>, error: { message: string, code?: string } | null } {
    const id = String(args.p_id)
    const incoming = structuredClone(args.p_data) as WarrantyRecord
    const pRev = args.p_rev as number | null | undefined
    const t = this.tables.get('warranties') ?? new Map<string, Row>()
    this.tables.set('warranties', t)
    const existing = t.get(id)
    if (this.refuseAll || (!existing && this.refuseInserts)) {
      return { data: [], error: { code: '42501', message: 'not assigned to this job' } }
    }
    if (existing?.deleted) return { data: [], error: { code: 'WD410', message: 'warranty was deleted' } }
    if (existing && pRev != null && pRev !== existing.rev) {
      this.skipped++
      return { data: [], error: null }
    }
    let clean: WarrantyRecord
    try {
      clean = existing ? mergeWarrantyForTech(existing.data as WarrantyRecord, incoming) : incoming
    } catch (e) {
      return { data: [], error: { code: '42501', message: e instanceof Error ? e.message : String(e) } }
    }
    const saved: Row = {
      id,
      data: structuredClone(clean),
      deleted: false,
      updated_at: this.stamp(),
      rev: existing ? existing.rev + 1 : 0,
    }
    t.set(id, saved)
    if (!existing) {
      for (const row of t.values()) {
        if (row.id === id || row.deleted) continue
        const current = row.data as WarrantyRecord
        if (current.voidedAt) continue
        const next = supersedeComponents(current, clean)
        if (next === current) continue
        row.data = structuredClone(next)
        row.rev += 1
        row.updated_at = this.stamp()
      }
    }
    return { data: [{ id: saved.id, rev: saved.rev }], error: null }
  }

  client(): SupabaseClient {
    const server = this
    const makeQuery = (table: string) => {
      let mode: 'select' | 'upsert' | 'update' = 'select'
      let upsertRows: Array<{ id: string, data: unknown, rev?: number }> = []
      let gteValue: string | null = null
      let idEq: string | null = null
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
        if (table === 'warranties' && mode === 'select') {
          server.warrantyPulls.push(idEq ? 'one' : gteValue ? 'since' : 'full')
          if (idEq && server.failOnePull) return { data: null, error: { message: 'network', code: 'PGRST000' } }
        }
        const rows = [...(server.tables.get(table)?.values() ?? [])]
          .filter((r) => !idEq || r.id === idEq)
          .filter((r) => !gteValue || r.updated_at >= gteValue)
          .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
          .map((r) => ({ org_id: 'org-1', id: r.id, data: structuredClone(r.data), deleted: r.deleted, updated_at: r.updated_at, rev: r.rev }))
        return { data: rows, error: null }
      }
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (col: string, v: string) => { if (col === 'id') idEq = v; return q },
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
      rpc: (name: string, args?: Record<string, unknown>) => {
        const payload = name === 'tech_upsert_warranty' && args
          ? server.applyTechWarrantyUpsert(args)
          : { data: name === 'tech_job_rows' ? structuredClone(server.techJobRows) : [], error: null as null }
        const result = Promise.resolve(payload)
        return Object.assign(result, { abortSignal: () => result })
      },
    } as unknown as SupabaseClient
  }
}

/**
 * Claims merge matching merge_warranty_for_tech. Components stay the
 * server's. A missing visit link is filled in. An outcome the server
 * does not already have is refused, not dropped. Claims with no id are
 * skipped.
 */
function mergeWarrantyForTech(oldData: WarrantyRecord, newData: WarrantyRecord): WarrantyRecord {
  const claims = oldData.claims.map((c) => ({ ...c }))
  for (const claim of newData.claims) {
    if (!claim.id) continue
    const stored = claims.find((c) => c.id === claim.id)
    if (stored) {
      if ((claim.resolution && claim.resolution !== stored.resolution) || (claim.resolvedAt && claim.resolvedAt !== stored.resolvedAt)) {
        throw new Error('tech cannot set a claim outcome')
      }
      if (!stored.visitJobId && claim.visitJobId) stored.visitJobId = claim.visitJobId
      else if (stored.visitJobId && claim.visitJobId && stored.visitJobId !== claim.visitJobId) {
        throw new Error('tech cannot change a claim visit')
      }
    } else {
      if (claim.resolution || claim.resolvedAt) throw new Error('tech cannot set a claim outcome')
      claims.push(structuredClone(claim))
    }
  }
  return { ...oldData, claims }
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

function completedWarrantyJob(): Job {
  return {
    id: 'job-1', createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T16:00:00.000Z',
    status: 'completed',
    customer: { name: 'Test Person', phone: '', email: '', address: '1 Main St' },
    serviceAddress: '1 Main St', description: '',
    items: [{ id: 'li-springs', name: 'Springs', qty: 1, price: 0, warrantyMonths: 24 }],
    scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
    completedAt: '2026-12-04T16:00:00.000Z',
  }
}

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
    sync.changed()
    await sync.run()
    expect(server.get('warranties', 'w_1')!.deleted).toBe(true)
  })

  it('a tech completing a job on the same equipment supersedes the older record on the server and on the next device', async () => {
    const catalog: CatalogItem[] = seedCatalog()
    const customer = { name: 'Test Person', phone: '469-555-0100', email: '', address: '1 Main St' }
    const line = (name: string, extra: Partial<LineItem> = {}): LineItem => ({ id: `li-${name}`, name, qty: 1, price: 0, ...extra })
    const option = (id: string, name: string, items: LineItem[], warrantyTerms: QuoteOption['warrantyTerms']): QuoteOption =>
      ({ id, tier: '', name, features: [], warranty: '', items, warrantyTerms })
    const quote = (id: string, opt: QuoteOption): Quote => ({
      id, number: 1001, status: 'approved', createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z',
      customer, title: 'Spring Replacement', note: '', options: [opt], addOns: [], showItems: true,
      approval: { optionId: opt.id, addOnIds: [], total: 0, signedName: 'Test Person', at: '2026-12-03T01:00:00.000Z' },
    })
    const job = (id: string, items: LineItem[], extra: Partial<Job>): Job => ({
      id, createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T16:00:00.000Z',
      status: 'completed', customer, serviceAddress: '1 Main St', description: '', items,
      scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
      completedAt: '2026-12-04T16:00:00.000Z', ...extra,
    })
    const springsAndCables = option('opt-a', 'Premium Spring Renewal', [
      line('Lifetime DuraMaster Springs', { catalogId: 'spr-3', variantId: 'pair' }),
      line('Lift Cables (Pair)'),
    ], { springs: null, parts: 60 })
    const springsOnly = option('opt-b', 'Standard Spring Pair', [
      line('Standard Springs', { catalogId: 'spr-1', variantId: 'pair' }),
    ], { springs: 24 })
    const jobA = job('job-a', springsAndCables.items, { quoteId: 'q-a', equipmentId: 'eq-1' })
    const jobOther = job('job-other', springsOnly.items, { quoteId: 'q-other', equipmentId: 'eq-2', completedAt: '2026-06-01T16:00:00.000Z' })
    const builtA = ensureWarrantyRecord([], jobA, quote('q-a', springsAndCables), catalog, '2026-12-04T17:00:00.000Z')
    const builtOther = ensureWarrantyRecord([], jobOther, quote('q-other', springsOnly), catalog, '2026-06-01T17:00:00.000Z')
    const recordA = builtA.record!
    const recordOther = builtOther.record!
    const voided: WarrantyRecord = {
      ...structuredClone(recordA),
      id: 'w_job-void',
      jobId: 'job-void',
      voidedAt: '2026-12-05T00:00:00.000Z',
      voidReason: 'Sale unwound',
    }
    // A roller with no door attached must not be treated as replaced.
    const unattached: WarrantyComponent = {
      key: 'rollers', category: 'rollers', label: 'Rollers',
      termMonths: 24, lifetime: false, expiresAt: '2028-12-04', coverage: 'covered',
    }
    recordA.components.push(unattached)

    const server = new FakeServer()
    server.put('warranties', recordA.id, recordA, 0)
    server.put('warranties', recordOther.id, recordOther, 0)
    server.put('warranties', voided.id, voided, 0)

    const techState = emptyState()
    const tech = new Sync(server.client(), 'org-1', false, techState, 'test-meta-tech-supersede', () => {}, () => {})
    await tech.run()
    expect(techState.warranties.map((r) => r.id).sort()).toEqual(['w_job-a', 'w_job-other', 'w_job-void'])

    // The tech completes job B on the same door. Locally the older springs
    // are marked replaced; that edit of the older record will not survive
    // the claims-only merge, so the server has to apply it when w_job-b lands.
    const jobB = job('job-b', springsOnly.items, {
      quoteId: 'q-b', equipmentId: 'eq-1', completedAt: '2027-03-01T16:00:00.000Z',
    })
    const completed = ensureWarrantyRecord(techState.warranties, jobB, quote('q-b', springsOnly), catalog, '2027-03-01T17:00:00.000Z')
    expect(completed.created).toBe(true)
    techState.warranties = completed.records
    await tech.run()

    const springsOf = (rec: WarrantyRecord | undefined) => rec?.components.find((c) => c.category === 'springs')
    const onServer = server.get('warranties', 'w_job-a')!
    const serverA = onServer.data as WarrantyRecord
    const serverB = server.get('warranties', 'w_job-b')!.data as WarrantyRecord
    expect(springsOf(serverA)).toMatchObject({ supersededAt: serverB.startDate, supersededByJobId: 'job-b' })
    // The older record's upload is claims-only, so the device's edit of it
    // (including its new updatedAt) must not be what landed. The springs
    // were replaced by the insert of w_job-b.
    expect(serverA.updatedAt).toBe('2026-12-04T17:00:00.000Z')
    expect(serverA.components.find((c) => c.category === 'cables')!.supersededAt).toBeUndefined()
    expect(serverA.components.find((c) => c.category === 'rollers')!.supersededAt).toBeUndefined()
    expect(springsOf(server.get('warranties', 'w_job-other')!.data as WarrantyRecord)!.supersededAt).toBeUndefined()
    expect(springsOf(server.get('warranties', 'w_job-void')!.data as WarrantyRecord)!.supersededAt).toBeUndefined()
    expect(springsOf(serverB)!.supersededAt).toBeUndefined()
    expect(onServer.rev).toBeGreaterThan(0)

    // The tech's own next pull must not bring the old springs back as covered.
    await tech.run()
    const techA = techState.warranties.find((r) => r.id === 'w_job-a')!
    expect(springsOf(techA)).toMatchObject({ supersededAt: serverB.startDate, supersededByJobId: 'job-b' })
    expect(techA.components.find((c) => c.category === 'cables')!.supersededAt).toBeUndefined()

    const officeState = emptyState()
    const office = new Sync(server.client(), 'org-1', true, officeState, 'test-meta-office-supersede', () => {}, () => {})
    await office.run()
    const officeA = officeState.warranties.find((r) => r.id === 'w_job-a')!
    const officeB = officeState.warranties.find((r) => r.id === 'w_job-b')!
    expect(springsOf(officeA)).toMatchObject({ supersededAt: officeB.startDate, supersededByJobId: 'job-b' })
    expect(officeA.components.find((c) => c.category === 'cables')!.supersededAt).toBeUndefined()
    expect(springsOf(officeState.warranties.find((r) => r.id === 'w_job-other'))!.supersededAt).toBeUndefined()
    expect(springsOf(officeState.warranties.find((r) => r.id === 'w_job-void'))!.supersededAt).toBeUndefined()
  })

  it('keeps a tech claim visit and refuses a claim outcome instead of dropping it', async () => {
    const server = new FakeServer()
    const withClaim = record('original')
    withClaim.claims = [{ ...claim }]
    server.put('warranties', 'w_1', withClaim, 0)
    const state = emptyState()
    const sync = new Sync(server.client(), 'org-1', false, state, 'test-meta-visit', () => {}, () => {})
    await sync.run()
    const local = state.warranties[0]!
    const localClaim = local.claims[0]!
    localClaim.visitJobId = 'job-visit'
    await sync.run()

    const saved = server.get('warranties', 'w_1')!.data as WarrantyRecord
    expect(saved.claims[0]).toMatchObject({ id: 'cl-1', visitJobId: 'job-visit' })
    expect(saved.claims[0]!.resolution).toBeUndefined()
    expect(saved.notes).toBe('original')

    vi.useFakeTimers()
    try {
      localClaim.resolution = 'Covered — repaired at no charge'
      localClaim.resolvedAt = '2026-12-05T12:00:00.000Z'
      state.photos.push({
        id: 'ph-1', jobId: 'job-1', path: 'org/ph-1.jpg', contentType: 'image/jpeg', size: 10,
        takenAt: '2026-12-05T12:00:00.000Z', createdAt: '2026-12-05T12:00:00.000Z',
      })
      await sync.run()
      // The refused warranty does not stop the photo, and the office copy comes back.
      expect(sync.status.state).toBe('idle')
      expect(sync.status.error).toBe('')
      expect(server.get('photos', 'ph-1')).toBeTruthy()
      const after = server.get('warranties', 'w_1')!.data as WarrantyRecord
      expect(after.claims[0]!.resolution).toBeUndefined()
      expect(after.claims[0]!.visitJobId).toBe('job-visit')
      expect(state.warranties[0]!.claims[0]!.resolution).toBeUndefined()
      vi.clearAllTimers()

      // An id-less claim must not be appended on a later upload.
      state.warranties[0]!.claims.push({ id: '', at: '2026-12-05T13:00:00.000Z', byUserId: 'u-tech', byName: 'Tech', note: 'noid', componentKeys: [] })
      await sync.run()
      expect((server.get('warranties', 'w_1')!.data as WarrantyRecord).claims.map((c) => c.id)).toEqual(['cl-1'])
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('keeps a new claim note when the server refuses the rest of the edit', async () => {
    const server = new FakeServer()
    const withClaim = record('original')
    withClaim.claims = [{ ...claim }]
    server.put('warranties', 'w_1', withClaim, 0)
    const state = emptyState()
    const notices: string[] = []
    const sync = new Sync(server.client(), 'org-1', false, state, 'test-meta-keep-claim', () => {}, () => {}, () => true, (t) => notices.push(t))
    await sync.run()
    const local = state.warranties[0]!
    local.claims[0]!.resolution = 'Covered — repaired at no charge'
    local.claims.push({
      id: 'cl-2', at: '2026-12-05T13:00:00.000Z', byUserId: 'u-tech', byName: 'Tech',
      note: 'Cable frayed', componentKeys: ['cables'], visitJobId: 'job-visit',
      resolution: 'Replaced', resolvedAt: '2026-12-05T14:00:00.000Z',
    })
    await sync.run()

    expect(state.warranties[0]!.claims.map((c) => c.id)).toEqual(['cl-1', 'cl-2'])
    expect(state.warranties[0]!.claims[0]!.resolution).toBeUndefined()
    const kept = state.warranties[0]!.claims[1]!
    expect(kept.note).toBe('Cable frayed')
    expect(kept.visitJobId).toBeUndefined()
    expect(kept.resolution).toBeUndefined()
    expect(notices).toEqual(['A warranty change was not saved. Your claim note will upload again: Cable frayed'])

    await sync.run()
    const saved = server.get('warranties', 'w_1')!.data as WarrantyRecord
    expect(saved.claims.map((c) => c.id)).toEqual(['cl-1', 'cl-2'])
    expect(saved.claims[1]).toMatchObject({ note: 'Cable frayed' })
    expect(saved.claims[1]!.visitJobId).toBeUndefined()
    expect(saved.claims[1]!.resolution).toBeUndefined()
    expect(notices).toHaveLength(1)
    expect(server.warrantyPulls.filter((p) => p === 'full')).toEqual(['full'])
  })

  it('a normal office deletion pull prevents tech backfill and upload across syncs (#200)', async () => {
    const server = new FakeServer()
    const job = completedWarrantyJob()
    const now = '2026-12-04T17:00:00.000Z'
    const warranty = ensureWarrantyRecord([], job, undefined, [], now).records[0]!
    server.techJobRows = [{ id: job.id, data: job, deleted: false, rev: 1, updated_at: job.updatedAt }]
    server.put('warranties', warranty.id, warranty, 1)
    const state = emptyState()
    const device = () => new Sync(server.client(), 'org-1', false, state, 'test-meta-office-delete', () => {})
    const sync = device()
    await sync.run()
    expect(state.warranties.map(w => w.id)).toEqual([warranty.id])
    const uploads = vi.spyOn(server, 'applyTechWarrantyUpsert')

    server.put('warranties', warranty.id, warranty, 2)
    server.get('warranties', warranty.id)!.deleted = true
    await sync.run()
    expect(server.warrantyPulls).toEqual(['full', 'since'])
    expect(state.warranties).toEqual([])
    const reconcile = (engine: Sync) => {
      const plan = planWarrantyBackfill(state.jobs, state.warranties, () => undefined, [], now, engine.refusedWarrantyIds())
      state.warranties = plan.records
      return plan.created
    }
    // The completed job alone would still generate a warranty.
    expect(planWarrantyBackfill(state.jobs, [], () => undefined, [], now).created).toHaveLength(1)
    expect(reconcile(sync)).toEqual([])

    // Reload without another tombstone to prove the saved mark prevents a fresh insert.
    server.tables.get('warranties')!.delete(warranty.id)
    const updatedAt = '2026-12-05T00:00:00.000Z'
    server.techJobRows = [{ id: job.id, data: { ...job, updatedAt }, deleted: false, rev: 2, updated_at: updatedAt }]
    const next = device()
    await next.run()
    expect(next.status.state).toBe('idle')
    expect(state.jobs[0]?.updatedAt).toBe(updatedAt)
    expect(reconcile(next)).toEqual([])
    expect(state.warranties).toEqual([])
    expect(uploads).not.toHaveBeenCalled()
  })

  it('does not rebuild or re-upload a new warranty the server keeps refusing', async () => {
    const server = new FakeServer()
    server.refuseInserts = true
    server.put('warranties', 'w_other', record('already there'), 0)
    const notices: string[] = []
    const state = emptyState()
    const job = completedWarrantyJob()
    state.jobs = [job]
    const built = ensureWarrantyRecord([], job, undefined, [], '2026-12-04T17:00:00.000Z')
    expect(built.created).toBe(true)
    state.warranties = built.records

    let warrantyRpcs = 0
    const client = server.client()
    const rawRpc = (client as unknown as { rpc: (name: string, args?: Record<string, unknown>) => unknown }).rpc
    ;(client as unknown as { rpc: (name: string, args?: Record<string, unknown>) => unknown }).rpc = (name: string, args?: Record<string, unknown>) => {
      if (name === 'tech_upsert_warranty') warrantyRpcs++
      if (name === 'tech_upsert_job') {
        const result = Promise.resolve({ data: [{ id: String(args?.p_id), rev: 1 }], error: null })
        return Object.assign(result, { abortSignal: () => result })
      }
      return rawRpc(name, args)
    }
    const sync = new Sync(client, 'org-1', false, state, 'test-meta-refuse-loop', () => {}, () => {}, () => true, (t) => notices.push(t))
    const backfill = (engine: Sync) => {
      const plan = planWarrantyBackfill(
        state.jobs, state.warranties, () => undefined, [], '2026-12-04T17:00:00.000Z', engine.refusedWarrantyIds(),
      )
      state.warranties = plan.records
      return plan
    }

    await sync.run()
    const first = backfill(sync)
    await sync.run()
    const second = backfill(sync)
    await sync.run()

    expect(warrantyRpcs).toBe(1)
    expect(notices).toEqual(['A warranty change was not saved. It will be tried again if that job is updated.'])
    expect(first.created).toEqual([])
    expect(second.created).toEqual([])
    expect(state.warranties.map((r) => r.id)).toEqual(['w_other'])
    expect(server.get('warranties', 'w_job-1')).toBeUndefined()
    expect(server.warrantyPulls.filter((p) => p === 'full')).toEqual(['full'])
    expect(sync.status.state).toBe('idle')
    expect(sync.status.error).toBe('')

    const reloaded = new Sync(client, 'org-1', false, state, 'test-meta-refuse-loop', () => {}, () => {}, () => true, (t) => notices.push(t))
    expect(reloaded.refusedWarrantyIds().has('w_job-1')).toBe(true)
    expect(backfill(reloaded).created).toEqual([])

    state.jobs[0]!.updatedAt = '2026-12-05T00:00:00.000Z'
    expect(reloaded.refusedWarrantyIds().has('w_job-1')).toBe(false)
    expect(backfill(reloaded).created.map((r) => r.id)).toEqual(['w_job-1'])
  })
  it('a refused new warranty sets status.refused and keeps the chip up (#196)', async () => {
    const server = new FakeServer()
    server.refuseInserts = true
    const state = emptyState()
    const job: Job = {
      id: 'job-1', createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T16:00:00.000Z',
      status: 'completed',
      customer: { name: 'Test Person', phone: '', email: '', address: '1 Main St' },
      serviceAddress: '1 Main St', description: '',
      items: [{ id: 'li-springs', name: 'Springs', qty: 1, price: 0, warrantyMonths: 24 }],
      scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
      completedAt: '2026-12-04T16:00:00.000Z',
    }
    state.jobs = [job]
    state.warranties = ensureWarrantyRecord([], job, undefined, [], '2026-12-04T17:00:00.000Z').records
    const client = server.client()
    const rawRpc = (client as unknown as { rpc: (n: string, a?: Record<string, unknown>) => unknown }).rpc
    ;(client as unknown as { rpc: unknown }).rpc = (name: string, args?: Record<string, unknown>) => {
      if (name === 'tech_upsert_job') {
        const result = Promise.resolve({ data: [{ id: String(args?.p_id), rev: 1 }], error: null })
        return Object.assign(result, { abortSignal: () => result })
      }
      return rawRpc(name, args)
    }
    vi.useFakeTimers()
    try {
      const sync = new Sync(client, 'org-1', false, state, 'test-meta-refused-chip-new', () => {}, () => {}, () => true, () => {})
      await sync.run()
      expect(state.warranties).toEqual([]) // dropped locally
      expect(sync.status.state).toBe('idle')
      expect(sync.status.retrying).toBe(false)
      expect(sync.status.refused).toBeGreaterThan(0)
      expect(syncChipFor(sync.status)?.kind).toBe('refused')
      // Still there on the next run.
      await sync.run()
      expect(sync.status.refused).toBeGreaterThan(0)
      // A later edit of the job lets a valid record be tried again: no longer refused.
      state.jobs[0]!.updatedAt = '2026-12-05T00:00:00.000Z'
      await sync.run()
      expect(sync.status.refused ?? 0).toBe(0)
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('a refused existing warranty whose office copy cannot be fetched sets status.refused and keeps the chip up (#196)', async () => {
    const server = new FakeServer()
    const withClaim = record('original')
    withClaim.claims = [{ ...claim }]
    server.put('warranties', 'w_1', withClaim, 0)
    const state = emptyState()
    vi.useFakeTimers()
    try {
      const sync = new Sync(server.client(), 'org-1', false, state, 'test-meta-refused-chip-existing', () => {}, () => {}, () => true, () => {})
      await sync.run()
      expect(sync.status.refused ?? 0).toBe(0)
      server.refuseAll = true
      server.failOnePull = true
      state.warranties[0]!.claims[0]!.resolution = 'Covered — repaired at no charge'
      await sync.run()
      expect(sync.status.state).toBe('idle')
      expect(sync.status.retrying).toBe(false)
      expect(sync.status.pending).toBeGreaterThan(0)
      expect(sync.status.refused).toBeGreaterThan(0)
      expect(syncChipFor(sync.status)?.kind).toBe('refused')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('a refused new warranty stops counting once its job is refused and removed (#196)', async () => {
    const server = new FakeServer()
    server.refuseInserts = true
    const state = emptyState()
    const job: Job = {
      id: 'job-1', createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T16:00:00.000Z',
      status: 'completed',
      customer: { name: 'Test Person', phone: '', email: '', address: '1 Main St' },
      serviceAddress: '1 Main St', description: '',
      items: [{ id: 'li-springs', name: 'Springs', qty: 1, price: 0, warrantyMonths: 24 }],
      scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
      completedAt: '2026-12-04T16:00:00.000Z',
    }
    state.jobs = [job]
    state.warranties = ensureWarrantyRecord([], job, undefined, [], '2026-12-04T17:00:00.000Z').records
    const client = server.client()
    const rawRpc = (client as unknown as { rpc: (n: string, a?: Record<string, unknown>) => unknown }).rpc
    let refuseJob = false
    ;(client as unknown as { rpc: unknown }).rpc = (name: string, args?: Record<string, unknown>) => {
      if (name === 'tech_upsert_job') {
        const result = Promise.resolve(refuseJob
          ? { data: [], error: { code: '42501', message: 'not assigned to this job' } }
          : { data: [{ id: String(args?.p_id), rev: 1 }], error: null })
        return Object.assign(result, { abortSignal: () => result })
      }
      return rawRpc(name, args)
    }
    vi.useFakeTimers()
    try {
      const sync = new Sync(client, 'org-1', false, state, 'test-meta-refused-chip-job-gone', () => {}, () => {}, () => true, () => {})
      await sync.run()
      expect(sync.status.refused).toBeGreaterThan(0)
      // The office reassigns the job; the tech's next edit is refused and the job is removed.
      refuseJob = true
      state.jobs[0]!.updatedAt = '2026-12-05T00:00:00.000Z'
      await sync.run()
      expect(state.jobs).toEqual([])
      expect(sync.status.state).toBe('idle')
      // The warranty's mark is dropped with its job. The refused job itself
      // now counts (#204), once: the tech still needs to know it was refused.
      expect(sync.status.refused).toBe(1)
      expect(syncChipFor(sync.status)?.kind).toBe('refused')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('a refused job upsert (42501) stops, removes the job without a tombstone, and never uploads its warranty', async () => {
    const server = new FakeServer()
    const base: Job = {
      id: 'job-1', createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T15:00:00.000Z',
      status: 'scheduled',
      customer: { name: 'Test Person', phone: '', email: '', address: '1 Main St' },
      serviceAddress: '1 Main St', description: '',
      items: [{ id: 'li-springs', name: 'Springs', qty: 1, price: 0, warrantyMonths: 24 }],
      scheduledDate: '', arrivalWindow: '', assigneeId: 'other-tech', assigneeName: 'Other',
    }
    server.put('jobs', 'job-1', base, 0)
    const notices: string[] = []
    const state = emptyState()
    let jobRpcs = 0
    let warrantyRpcs = 0
    const client = server.client()
    const rawRpc = (client as unknown as { rpc: (n: string, a?: Record<string, unknown>) => unknown }).rpc
    ;(client as unknown as { rpc: unknown }).rpc = (name: string, args?: Record<string, unknown>) => {
      if (name === 'tech_upsert_job') {
        jobRpcs++
        const result = Promise.resolve({ data: [], error: { code: '42501', message: 'not assigned to this job' } })
        return Object.assign(result, { abortSignal: () => result })
      }
      if (name === 'tech_upsert_warranty') warrantyRpcs++
      return rawRpc(name, args)
    }
    const sync = new Sync(client, 'org-1', false, state, 'test-meta-job-refuse', () => {}, () => {}, () => true, (t) => notices.push(t))
    state.jobs = [structuredClone(base)] // the tech's device already holds it

    // Offline: the tech completes it and the device builds its warranty.
    const job = state.jobs[0]!
    job.status = 'completed'
    job.completedAt = job.updatedAt = '2026-12-04T16:00:00.000Z'
    state.warranties = ensureWarrantyRecord([], job, undefined, [], '2026-12-04T17:00:00.000Z').records
    expect(state.warranties).toHaveLength(1)

    await sync.run()
    await sync.run()

    expect(jobRpcs).toBe(1) // not re-sent once the refusal is dealt with
    expect(warrantyRpcs).toBe(0)
    expect(state.jobs).toEqual([]) // techs cannot read jobs: removed, not rolled back
    expect(state.warranties).toEqual([])
    // The store's deep watcher calls changed() after the removal: no tombstone,
    // so no tech_delete_jobs can ever be sent for this job or its warranty.
    sync.changed()
    expect(sync.tombstoneIds('jobs')).toEqual([])
    expect(sync.tombstoneIds('warranties')).toEqual([])
    await sync.run()
    expect(server.get('jobs', 'job-1')).toBeDefined()
    expect(server.get('jobs', 'job-1')?.deleted).toBeFalsy()
    expect(jobRpcs).toBe(1)
    expect(server.get('warranties', 'w_job-1')).toBeUndefined()
    expect(notices).toEqual(["Job reassigned. Your offline changes weren't saved."])
    expect(sync.status.state).toBe('idle')
  })

  it('strips a tech crew change before upload and restores the saved crew on 42501', async () => {
    const server = new FakeServer()
    const base: Job = {
      id: 'job-crew', createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T15:00:00.000Z',
      status: 'scheduled',
      customer: { name: 'Test Person', phone: '', email: '', address: '1 Main St' },
      serviceAddress: '1 Main St', description: '',
      items: [{ id: 'li-springs', name: 'Springs', qty: 1, price: 0 }],
      scheduledDate: '', arrivalWindow: '', assigneeId: 'tech-1', assigneeName: 'Tess',
      assigneeIds: ['tech-1', 'tech-2'], assigneeNames: ['Tess', 'Blair'],
    }
    server.put('jobs', 'job-crew', base, 1)
    server.techJobRows = [{ id: 'job-crew', data: structuredClone(base), deleted: false, updated_at: base.updatedAt, rev: 1 }]
    const notices: string[] = []
    const state = emptyState()
    const sent: unknown[] = []
    const client = server.client()
    const rawRpc = (client as unknown as { rpc: (n: string, a?: Record<string, unknown>) => unknown }).rpc
    ;(client as unknown as { rpc: unknown }).rpc = (name: string, args?: Record<string, unknown>) => {
      if (name === 'tech_upsert_job') {
        sent.push(args?.p_data)
        const result = Promise.resolve({ data: [], error: { code: '42501', message: 'not assigned to this job' } })
        return Object.assign(result, { abortSignal: () => result })
      }
      return rawRpc(name, args)
    }
    const sync = new Sync(client, 'org-1', false, state, 'test-meta-crew-lock', () => {}, () => {}, () => true, (t) => notices.push(t))
    state.jobs = [structuredClone(base)]
    await sync.run()
    const job = state.jobs[0]!
    job.assigneeIds = ['tech-1', 'tech-2', 'tech-3']
    job.assigneeNames = ['Tess', 'Blair', 'Cam']
    job.updatedAt = '2026-12-04T16:00:00.000Z'
    await sync.run()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ assigneeIds: ['tech-1', 'tech-2'], assigneeId: 'tech-1' })
    expect(state.jobs).toHaveLength(1)
    expect(state.jobs[0]!.assigneeIds).toEqual(['tech-1', 'tech-2'])
    expect(notices).toEqual(['Only the owner can change who\'s on this job.'])
  })

  it('a tech write the server refuses as deleted (WD410) is dropped as gone, not marked synced (#197)', async () => {
    const server = new FakeServer()
    const rec = {
      id: 'w_job-1', source: 'job', jobId: 'job-1', customer: { name: 'T', phone: '', email: '', address: '1 Main St' },
      serviceAddress: '1 Main St', startDate: '2026-12-01', components: [], claims: [],
      createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T15:00:00.000Z',
    } as unknown as WarrantyRecord
    server.put('warranties', 'w_job-1', rec, 0)
    const notices: string[] = []
    const sticky: { msg: string, sticky?: boolean }[] = []
    const state = emptyState()
    const client = server.client()
    const rawRpc = (client as unknown as { rpc: (n: string, a?: Record<string, unknown>) => unknown }).rpc
    let deleteBeforeUpload = false
    ;(client as unknown as { rpc: unknown }).rpc = (name: string, args?: Record<string, unknown>) => {
      // The office deletes the row after the tech's pull, before the upload.
      if (deleteBeforeUpload && name === 'tech_upsert_warranty') server.get('warranties', 'w_job-1')!.deleted = true
      return rawRpc(name, args)
    }
    vi.useFakeTimers()
    try {
      const sync = new Sync(client, 'org-1', false, state, 'test-meta-wd410', () => {}, () => {}, () => true, (t) => notices.push(t), (msg, s) => sticky.push({ msg, sticky: s }))
      await sync.run()
      expect(state.warranties).toHaveLength(1)
      state.warranties[0]!.claims.push({ id: 'c1', at: '2026-12-05T10:00:00.000Z', byUserId: 'u', byName: 'Tech', note: 'Spring snapped' } as never)
      deleteBeforeUpload = true
      sync.changed()
      await sync.run()
      expect(state.warranties).toEqual([])
      // Sticky notice from the sync layer names the customer and the parked claim.
      const gone = sticky.filter((n) => n.msg.includes('removed in the office'))
      expect(gone).toHaveLength(1)
      expect(gone[0]!.sticky).toBe(true)
      expect(gone[0]!.msg).toContain('for T')
      expect(gone[0]!.msg).toContain('Spring snapped')
      expect(sync.status.refused ?? 0).toBe(0)
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
})

it('defers a new invoice only while its job is on this device and has not uploaded', async () => {
  const server = new FakeServer()
  const state = emptyState()
  const sync = new Sync(server.client(), 'org-1', true, state, 'test-invoice-held', () => {}, () => {})
  await sync.run()
  const first = completedWarrantyJob()
  first.id = 'job-first'
  const late = completedWarrantyJob()
  late.id = 'job-late'
  state.jobs.push(first)
  state.invoices.push({ id: 'inv', jobId: late.id, number: 1001, payments: [], status: 'unpaid',
    customer: late.customer, createdAt: late.createdAt, updatedAt: late.updatedAt,
    serviceAddress: '', description: '', items: [], total: 0 })
  // The late job lands after this push has already snapshotted jobs.
  server.beforeUpsert = () => { state.jobs.push(late) }
  await sync.run()
  expect(server.get('jobs', 'job-first')).toBeDefined()
  expect(server.get('jobs', 'job-late')).toBeUndefined()
  expect(server.get('invoices', 'inv')).toBeUndefined()
  await sync.run()
  expect(server.get('jobs', 'job-late')).toBeDefined()
  expect(server.get('invoices', 'inv')?.data).toMatchObject({ jobId: 'job-late' })
})

it('uploads a new invoice when its job is not on this device', async () => {
  const server = new FakeServer()
  const state = emptyState()
  const sync = new Sync(server.client(), 'org-1', true, state, 'test-invoice-orphan', () => {}, () => {})
  await sync.run()
  const customer = { name: 'Pat Example', phone: '', email: '', address: '' }
  const base = { number: 1001, payments: [], status: 'unpaid' as const, customer,
    createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T15:00:00.000Z',
    serviceAddress: '', description: '', items: [], total: 0 }
  state.invoices.push({ ...base, id: 'inv-gone', jobId: 'job-gone' })
  state.invoices.push({ ...base, id: 'inv-none', jobId: '', number: 1002 })
  await sync.run()
  expect(server.get('invoices', 'inv-gone')?.data).toMatchObject({ jobId: 'job-gone' })
  expect(server.get('invoices', 'inv-none')?.data).toMatchObject({ jobId: '' })
  expect(server.get('jobs', 'job-gone')).toBeUndefined()
})

it('keeps an existing company’s saved Safety Club item on first sync (#410)', async () => {
  const server = new FakeServer()
  const saved = { id: 'club-yr', category: 'Service', name: 'TrueSafe Safety Club - Annual', price: 149 }
  server.put('catalog_items', saved.id, saved, 1)
  const state = emptyState()
  const seed = vi.fn()
  const sync = new Sync(server.client(), 'org-1', true, state, 'test-existing-pricebook', seed, () => {})

  await sync.run()

  expect(seed).not.toHaveBeenCalled()
  expect(state.catalog).toEqual([saved])
  expect(server.get('catalog_items', saved.id)).toMatchObject({ data: saved, rev: 1 })
})
