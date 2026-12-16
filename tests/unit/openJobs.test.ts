import { describe, expect, it } from 'vitest'
import { dropOpenJobPrices, isOpenJob, mapOpenJobRows, openJobView } from '../../app/utils/openJobs'

const TODAY = '2026-12-16'

describe('isOpenJob', () => {
  it('includes unassigned jobs whether or not they have a date', () => {
    expect(isOpenJob({ assigneeId: '', status: 'scheduled' })).toBe(true)
    expect(isOpenJob({ assigneeId: '  ', status: 'in_progress' })).toBe(true)
    expect(isOpenJob({ assigneeId: '', status: 'scheduled', deleted: false })).toBe(true)
  })

  it('leaves out assigned and finished jobs', () => {
    expect(isOpenJob({ assigneeId: 'tech-1', status: 'scheduled' })).toBe(false)
    for (const status of ['completed', 'invoiced', 'paid', 'cancelled']) {
      expect(isOpenJob({ assigneeId: '', status })).toBe(false)
    }
    expect(isOpenJob({ assigneeId: '', status: 'scheduled', deleted: true })).toBe(false)
    expect(isOpenJob(null)).toBe(false)
  })
})

describe('openJobView', () => {
  it('shows the same facts as an assigned job and drops price, cost, and margin', () => {
    const view = openJobView('job-1', {
      status: 'scheduled',
      assigneeId: '',
      scheduledDate: TODAY,
      arrivalWindow: '8–10 AM',
      customer: { name: 'Pat' },
      serviceAddress: '1 Main',
      description: 'Springs',
      items: [{ name: 'Spring', price: 180, cost: 40 }],
      margin: 77,
      invoiceId: 'inv-1',
    }, TODAY)
    expect(view).toEqual({
      id: 'job-1',
      customerName: 'Pat',
      serviceAddress: '1 Main',
      when: 'Today · 8–10 AM',
      description: 'Springs',
    })
    expect(JSON.stringify(view)).not.toMatch(/180|40|margin|invoice|cost|price/)
  })

  it('keeps an unscheduled job and names it that way', () => {
    expect(openJobView('job-2', { status: 'scheduled', assigneeId: '', scheduledDate: '', customer: { name: '' } }, TODAY))
      .toMatchObject({ customerName: 'No name', when: 'Not scheduled' })
  })

  it('drops zeroed item price keys from the list_open_jobs payload', () => {
    const raw = {
      status: 'scheduled',
      assigneeId: '',
      scheduledDate: TODAY,
      customer: { name: 'Pat' },
      items: [{ name: 'Spring', price: 0, cost: 0, qty: 1 }],
      margin: 0,
    }
    const cleaned = dropOpenJobPrices(raw) as { items: Array<Record<string, unknown>>, margin: number }
    expect(cleaned.items[0]).toEqual({ name: 'Spring', qty: 1 })
    expect(cleaned.items[0]).not.toHaveProperty('price')
    expect(cleaned.items[0]).not.toHaveProperty('cost')
    expect(JSON.stringify(cleaned)).not.toMatch(/"price"|"cost"/)
    expect(raw.items[0]).toEqual({ name: 'Spring', price: 0, cost: 0, qty: 1 })
    const rows = mapOpenJobRows([{ id: 'job-1', data: raw }], TODAY)
    expect(rows).toEqual([{
      id: 'job-1',
      customerName: 'Pat',
      serviceAddress: '',
      when: 'Today',
      description: '',
    }])
    expect(JSON.stringify(rows)).not.toMatch(/price|cost|margin/)
  })

  it('drops a job that is no longer open', () => {
    expect(openJobView('job-3', { status: 'paid', assigneeId: '', customer: { name: 'Pat' } }, TODAY)).toBeNull()
    expect(openJobView('job-4', { status: 'scheduled', assigneeId: 'tech-2', customer: { name: 'Pat' } }, TODAY)).toBeNull()
  })
})
