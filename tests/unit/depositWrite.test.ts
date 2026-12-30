import { describe, expect, it } from 'vitest'
import { persistDepositWrite } from '../../app/utils/depositWrite'
import type { Invoice } from '../../app/utils/types'

function invoice(deposit?: Invoice['deposit']): Invoice {
  return {
    id: 'inv-1',
    number: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    status: 'unpaid',
    jobId: 'job-1',
    customer: { name: 'Pat', phone: '', email: '', address: '' },
    serviceAddress: '',
    description: '',
    items: [],
    total: 200,
    deposit,
  }
}

const held = { type: 'amount' as const, value: 50, amount: 50, requestedAt: '2026-12-01T00:00:00.000Z' }

describe('deposit write failures', () => {
  it('restores the deposit and reports an expired session instead of looking successful', async () => {
    const inv = invoice()
    inv.updatedAt = '2026-12-02T00:00:00.000Z'
    let dirty = true
    const result = await persistDepositWrite({
      invoice: inv,
      previous: held,
      previousUpdatedAt: '2026-12-01T00:00:00.000Z',
      action: 'remove',
      run: async () => {},
      status: () => ({ state: 'error', error: 'JWT expired' }),
      stillDirty: () => dirty,
      refreshSession: async () => false,
      onLine: () => true,
    })
    expect(result).toEqual({ ok: false, message: "Couldn't remove the deposit. Your session expired. Sign in again." })
    expect(inv.deposit).toEqual(held)
    expect(inv.updatedAt).toBe('2026-12-01T00:00:00.000Z')
  })

  it('refreshes the session once and keeps the change when the retry uploads', async () => {
    const inv = invoice()
    let attempts = 0
    const result = await persistDepositWrite({
      invoice: inv,
      previous: held,
      previousUpdatedAt: '2026-12-01T00:00:00.000Z',
      action: 'remove',
      run: async () => { attempts += 1 },
      status: () => attempts < 2 ? { state: 'error', error: 'JWT expired' } : { state: 'idle', error: '' },
      stillDirty: () => attempts < 2,
      refreshSession: async () => true,
      onLine: () => true,
    })
    expect(result).toEqual({ ok: true })
    expect(attempts).toBe(2)
    expect(inv.deposit).toBeUndefined()
  })

  it('keeps the deposit change when this invoice is clean even if sync reports a global error', async () => {
    const inv = invoice()
    const result = await persistDepositWrite({
      invoice: inv,
      previous: held,
      previousUpdatedAt: '2026-12-01T00:00:00.000Z',
      action: 'remove',
      run: async () => {},
      status: () => ({ state: 'error', error: 'Could not upload a job note' }),
      stillDirty: () => false,
      onLine: () => true,
    })
    expect(result).toEqual({ ok: true })
    expect(inv.deposit).toBeUndefined()
  })

  it('keeps an offline remove so the deposit can upload later', async () => {
    const inv = invoice()
    const result = await persistDepositWrite({
      invoice: inv,
      previous: held,
      previousUpdatedAt: '2026-12-01T00:00:00.000Z',
      action: 'remove',
      run: async () => {},
      status: () => ({ state: 'offline', error: '' }),
      stillDirty: () => true,
      onLine: () => false,
    })
    expect(result).toEqual({ ok: true })
    expect(inv.deposit).toBeUndefined()
  })
})
