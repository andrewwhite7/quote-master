import { describe, expect, it } from 'vitest'
import { jobDisplayTotal, jobHistorical } from '../../app/utils/jobs'

const hist = { source: 'hcp' as const, externalId: 'job_1', invoiceNumber: '1042', totalCents: 18550, batch: 'b1' }
const item = (price: number, qty = 1) => ({ id: 'i', name: 'Spring', price, qty }) as never

describe('jobDisplayTotal', () => {
  it('uses live line items for live jobs', () => {
    expect(jobDisplayTotal({ items: [item(100, 2)] })).toBe(200)
  })

  it('prefers the live total over historical when both exist', () => {
    expect(jobDisplayTotal({ items: [item(50)], historical: hist })).toBe(50)
  })

  it('falls back to the imported historical total in dollars', () => {
    expect(jobDisplayTotal({ items: [], historical: hist })).toBe(185.5)
  })

  it('is 0 when historical is missing or stripped', () => {
    expect(jobDisplayTotal({ items: [] })).toBe(0)
    expect(jobDisplayTotal({ items: [], historical: undefined })).toBe(0)
    expect(jobDisplayTotal({ items: [], historical: null as never })).toBe(0)
    expect(jobDisplayTotal({ items: [], historical: { source: 'hcp' } as never })).toBe(0)
  })
})

describe('jobHistorical', () => {
  it('returns the invoice number and cents', () => {
    expect(jobHistorical({ historical: hist })).toEqual({ totalCents: 18550, invoiceNumber: '1042' })
  })

  it('returns null for live or stripped jobs', () => {
    expect(jobHistorical({})).toBeNull()
    expect(jobHistorical(null)).toBeNull()
  })

  it('tolerates a missing invoice number', () => {
    expect(jobHistorical({ historical: { ...hist, invoiceNumber: undefined as never } })?.invoiceNumber).toBe('')
  })
})
