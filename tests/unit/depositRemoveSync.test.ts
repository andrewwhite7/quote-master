import { afterEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { closeStore, currentSync, initStore, useStore } from '../../app/composables/useStore'
import type { Membership } from '../../app/composables/useSession'
import { takePayment } from '../../app/utils/sync'
import { paymentsOf } from '../../app/utils/payments'
import type { Invoice } from '../../app/utils/types'

vi.mock('../../app/utils/tabLock', async () => {
  const { ref } = await import('vue')
  return {
    otherTab: ref(false),
    claimTab: async (_org: string, hooks: { onGranted: () => void }) => { hooks.onGranted(); return true },
    releaseTabLock: () => {},
    handoffTab: async () => {},
    confirmStillHolder: async () => true,
    tabClaimPending: () => false,
  }
})
vi.mock('../../app/composables/usePhotos', () => ({
  startPhotoSync: async () => {},
  stopPhotoSync: () => {},
  photoPumpSettled: async () => {},
  retryFailedPhotos: async () => {},
}))

const mem = new Map<string, string>()
afterEach(() => { closeStore(); mem.clear(); vi.unstubAllGlobals() })

const member = (): Membership => ({
  userId: 'owner-1', email: 'owner@example.com', orgId: 'org-deposit-remove', orgName: 'Example Co',
  role: 'admin', displayName: 'Owner', onboarded: true,
})

const deposit = (amount: number, at: string) => ({ type: 'amount' as const, value: amount, amount, requestedAt: at })

function invoice(extra: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-dep',
    number: 1094,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    status: 'unpaid',
    jobId: 'job-dep',
    customer: { name: 'Pat', phone: '', email: '', address: '' },
    serviceAddress: '',
    description: '',
    items: [{ id: 'li-1', name: 'Service', qty: 1, price: 645 }],
    total: 645,
    payments: [],
    ...extra,
  }
}

it('does not copy an older server deposit onto a newer local removal', () => {
  const local = invoice({ updatedAt: '2026-12-02T00:00:00.000Z' })
  const server = invoice({ deposit: deposit(150, '2026-12-01T12:00:00.000Z'), updatedAt: '2026-12-01T12:00:00.000Z' })
  takePayment(local, server)
  expect(local.deposit).toBeUndefined()
})

it('does not restore an older $150 deposit over a newer $120 deposit', () => {
  const local = invoice({ deposit: deposit(120, '2026-12-02T00:00:00.000Z'), updatedAt: '2026-12-02T00:00:00.000Z' })
  const server = invoice({ deposit: deposit(150, '2026-12-01T12:00:00.000Z'), updatedAt: '2026-12-01T12:00:00.000Z' })
  takePayment(local, server)
  expect(local.deposit?.amount).toBe(120)
})

it('still copies a server deposit onto an older local copy that never had one', () => {
  const local = invoice({ updatedAt: '2026-12-01T00:00:00.000Z' })
  const server = invoice({ deposit: deposit(150, '2026-12-02T00:00:00.000Z'), updatedAt: '2026-12-02T00:00:00.000Z' })
  takePayment(local, server)
  expect(local.deposit?.amount).toBe(150)
})

it('drops a payment the office deleted and keeps a new local payment', () => {
  const gone = { id: 'p-old', method: 'cash' as const, amount: 20, at: '2026-12-01T10:00:00.000Z', by: 'office' }
  const kept = { id: 'p-new', method: 'check' as const, amount: 15, at: '2026-12-01T11:00:00.000Z', by: 'tech' }
  const base = invoice({ payments: [gone], status: 'partial', updatedAt: '2026-12-01T10:00:00.000Z' })
  const local = invoice({ payments: [gone, kept], status: 'partial', updatedAt: '2026-12-01T11:00:00.000Z' })
  const server = invoice({ payments: [], status: 'unpaid', updatedAt: '2026-12-01T12:00:00.000Z' })
  takePayment(local, server, base)
  expect(local.payments?.map((p) => p.id)).toEqual(['p-new'])
})

it('clears a deleted full payment and the legacy payment field on a paid invoice', () => {
  const p1 = { id: 'p1', method: 'cash' as const, amount: 100, at: '2026-12-01T10:00:00.000Z', by: 'office' }
  const paid = { total: 100, payments: [p1], payment: { ...p1, amount: 100 }, status: 'paid' as const, updatedAt: '2026-12-01T10:00:00.000Z' }
  const base = invoice(paid)
  const local = invoice(paid)
  const server = invoice({ total: 100, payments: [], status: 'unpaid', updatedAt: '2026-12-01T12:00:00.000Z' })
  takePayment(local, server, base)
  expect(local.payments).toEqual([])
  expect(local.payment).toBeUndefined()
  expect(local.status).toBe('unpaid')
  expect(paymentsOf(local)).toEqual([])
})

it('keeps a replacement office payment and a new tech payment after a full payment is deleted', () => {
  const p1 = { id: 'p1', method: 'cash' as const, amount: 100, at: '2026-12-01T10:00:00.000Z', by: 'office' }
  const p2 = { id: 'p2', method: 'check' as const, amount: 50, at: '2026-12-01T11:00:00.000Z', by: 'tech' }
  const p3 = { id: 'p3', method: 'cash' as const, amount: 40, at: '2026-12-01T12:00:00.000Z', by: 'office' }
  const base = invoice({ total: 100, payments: [p1], payment: { ...p1, amount: 100 }, status: 'paid', updatedAt: '2026-12-01T10:00:00.000Z' })
  const local = invoice({ total: 100, payments: [p1, p2], payment: { ...p1, amount: 100 }, status: 'paid', updatedAt: '2026-12-01T11:00:00.000Z' })
  const server = invoice({ total: 100, payments: [p3], status: 'partial', updatedAt: '2026-12-01T12:00:00.000Z' })
  takePayment(local, server, base)
  expect(local.payments?.map((p) => p.id).sort()).toEqual(['p2', 'p3'])
  expect(paymentsOf(local).map((p) => p.id).sort()).toEqual(['p2', 'p3'])
})

type Row = { id: string, data: Record<string, unknown>, deleted: boolean, updated_at: string, rev?: number, number?: number }

function memoryDb(seed: Invoice) {
  const invoices = new Map<string, Row>([[seed.id, {
    id: seed.id, data: JSON.parse(JSON.stringify(seed)), deleted: false, updated_at: seed.updatedAt, rev: 1, number: seed.number,
  }]])
  const from = (name: string) => {
    let pending: Row[] | null = null
    const b: Record<string, unknown> = {}
    const result = () => {
      if (name === 'organizations') return { data: { settings: { businessName: 'Example Co' }, next_quote_number: 1001, next_invoice_number: 1100 }, error: null }
      if (pending) return { data: pending, error: null }
      if (name === 'invoices') return { data: [...invoices.values()], error: null }
      return { data: [], error: null }
    }
    for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
    b.single = () => Promise.resolve(result())
    b.upsert = (rows: Array<{ id: string, data: Record<string, unknown>, number?: number }>) => {
      pending = rows.map((r) => {
        const prev = invoices.get(r.id)
        const saved: Row = {
          id: r.id, data: JSON.parse(JSON.stringify(r.data)), deleted: false,
          updated_at: new Date().toISOString(), rev: (prev?.rev ?? 0) + 1, number: r.number ?? prev?.number,
        }
        if (name === 'invoices') invoices.set(r.id, saved)
        return saved
      })
      return b
    }
    b.update = () => b
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
    return b
  }
  return {
    invoices,
    client: {
      auth: {
        getSession: async () => ({ data: { session: { user: { id: 'owner-1' }, access_token: 't' } } }),
        refreshSession: async () => ({ data: { session: { user: { id: 'owner-1' } } }, error: null }),
      },
      from,
      rpc: () => { const p = Promise.resolve({ data: [], error: null }); return Object.assign(p, { abortSignal: () => p }) },
    } as unknown as SupabaseClient,
  }
}

function stubApp(db: SupabaseClient) {
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('useSupabaseClient', () => db)
  vi.stubGlobal('useAppToast', () => ({ show: () => {} }))
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
  vi.stubGlobal('$fetch', async () => ({}))
}

async function ready(seed: Invoice) {
  const db = memoryDb(seed)
  stubApp(db.client)
  await initStore(member())
  await vi.waitFor(() => {
    expect(currentSync()!.status.pending).toBe(0)
    expect(useStore().state.invoices.some((row) => row.id === seed.id)).toBe(true)
  }, { timeout: 8000, interval: 40 })
  return db
}

it('keeps a removed deposit removed after sync and a pull', async () => {
  const seed = invoice({ deposit: deposit(150, '2026-12-01T12:00:00.000Z'), updatedAt: '2026-12-01T12:00:00.000Z' })
  const db = await ready(seed)
  const { state, commitRemoveDeposit } = useStore()
  const inv = state.invoices.find((row) => row.id === seed.id)!
  const result = await commitRemoveDeposit(inv)
  expect(result).toEqual({ ok: true })
  expect(inv.deposit).toBeUndefined()
  expect((db.invoices.get(seed.id)!.data as Invoice).deposit).toBeUndefined()
  await currentSync()!.run()
  expect(state.invoices.find((row) => row.id === seed.id)!.deposit).toBeUndefined()
  expect(currentSync()!.status.pending).toBe(0)
})

it('keeps the deposit removed after a double remove', async () => {
  const seed = invoice({ deposit: deposit(120, '2026-12-02T00:00:00.000Z'), updatedAt: '2026-12-02T00:00:00.000Z' })
  const db = await ready(seed)
  const { state, commitRemoveDeposit } = useStore()
  const inv = state.invoices.find((row) => row.id === seed.id)!
  expect(await commitRemoveDeposit(inv)).toEqual({ ok: true })
  expect(await commitRemoveDeposit(inv)).toEqual({ ok: true })
  expect(inv.deposit).toBeUndefined()
  expect((db.invoices.get(seed.id)!.data as Invoice).deposit).toBeUndefined()
})

it('keeps a removal that is reloaded immediately after the write', async () => {
  const seed = invoice({ deposit: deposit(150, '2026-12-01T12:00:00.000Z'), updatedAt: '2026-12-01T12:00:00.000Z' })
  const db = await ready(seed)
  const { state, commitRemoveDeposit } = useStore()
  const inv = state.invoices.find((row) => row.id === seed.id)!
  const pending = commitRemoveDeposit(inv)
  await pending
  closeStore()
  stubApp(db.client)
  await initStore(member())
  await vi.waitFor(() => {
    expect(useStore().state.invoices.find((row) => row.id === seed.id)).toBeTruthy()
  }, { timeout: 8000, interval: 40 })
  expect(useStore().state.invoices.find((row) => row.id === seed.id)!.deposit).toBeUndefined()
  expect((db.invoices.get(seed.id)!.data as Invoice).deposit).toBeUndefined()
})
