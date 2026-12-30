import { describe, expect, it } from 'vitest'
import { techMaySeeJobLinkedInvoice } from '../../app/utils/jobLinkedInvoice'
import { sanitizeTechState, type SyncState } from '../../app/utils/sync'

describe('tech linked invoice on a job (#584)', () => {
  const invoiced = {
    status: 'invoiced',
    assigneeId: 'tech-1',
    assigneeIds: ['tech-1', 'tech-2'],
  }

  it('lets any assigned tech see the linked invoice', () => {
    expect(techMaySeeJobLinkedInvoice(invoiced, 'tech-1')).toBe(true)
    expect(techMaySeeJobLinkedInvoice(invoiced, 'tech-2')).toBe(true)
    expect(techMaySeeJobLinkedInvoice({ ...invoiced, status: 'paid' }, 'tech-2')).toBe(true)
  })

  it('hides the linked invoice from an unassigned tech', () => {
    expect(techMaySeeJobLinkedInvoice(invoiced, 'tech-other')).toBe(false)
    expect(techMaySeeJobLinkedInvoice({ status: 'invoiced', assigneeIds: [] }, 'tech-1')).toBe(false)
    expect(techMaySeeJobLinkedInvoice({ status: 'completed', assigneeId: 'tech-1' }, 'tech-1')).toBe(false)
  })

  it('still strips invoice ids and invoice rows from a tech copy', () => {
    const state = {
      catalog: [], templates: [], quotes: [],
      invoices: [{ id: 'inv-1', number: 1122 }],
      jobs: [{ id: 'j1', invoiceId: 'inv-1', items: [{ id: 'l1', name: 'Spring', qty: 1, price: 100, cost: 40 }] }],
    } as unknown as SyncState
    sanitizeTechState(state)
    expect(state.invoices).toHaveLength(0)
    expect(state.jobs[0]!.invoiceId).toBeUndefined()
  })
})
