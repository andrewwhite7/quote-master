import { describe, expect, it } from 'vitest'
import { localEditIsNewer, preferNewerSameField, replacedEditNotice } from '../../app/utils/fieldConflict'

const base = () => ({
  id: 'q1',
  note: 'base note',
  title: 'Base title',
  updatedAt: '2026-12-30T12:00:00.000Z',
  customer: { name: 'Pat', phone: '' },
})

describe('same-field edit time (#70 A6)', () => {
  it('keeps the newer server note and names the replaced field', () => {
    const mine = { ...base(), note: 'A6 note S1 offline older', updatedAt: '2026-12-30T12:00:10.000Z' }
    const theirs = { ...base(), note: 'A6 note S2 online newer', updatedAt: '2026-12-30T12:00:26.000Z' }
    const merged = { ...mine }
    const out = preferNewerSameField({
      base: base(),
      mine,
      theirs,
      merged,
      stamps: { note: { at: '2026-12-30T12:00:10.000Z', value: JSON.stringify(mine.note) } },
      serverAt: '2026-12-30T12:00:26.000Z',
      baseClock: { serverAt: '2026-12-30T12:00:00.000Z', seenAt: '2026-12-30T12:00:00.000Z' },
    })
    expect((out.merged as { note: string }).note).toBe('A6 note S2 online newer')
    expect(out.dropped).toEqual(['note'])
    expect(replacedEditNotice(out.dropped)).toBe('Your offline change to Note was replaced by a newer edit from another device.')
  })

  it('does not treat a re-send stamp as a same-field conflict', () => {
    const mine = { ...base(), lastSentAt: '2026-12-30T12:00:40.000Z', updatedAt: '2026-12-30T12:00:40.000Z' }
    const theirs = { ...base(), lastSentAt: '2026-12-30T12:00:05.000Z', updatedAt: '2026-12-30T12:00:05.000Z' }
    const out = preferNewerSameField({
      base: { ...base(), lastSentAt: '2026-12-30T12:00:05.000Z' },
      mine,
      theirs,
      merged: { ...mine },
      stamps: { lastSentAt: { at: '2026-12-30T12:00:10.000Z', value: JSON.stringify(mine.lastSentAt) } },
      serverAt: '2026-12-30T12:00:50.000Z',
      baseClock: { serverAt: '2026-12-30T12:00:00.000Z', seenAt: '2026-12-30T12:00:00.000Z' },
    })
    expect((out.merged as { lastSentAt: string }).lastSentAt).toBe('2026-12-30T12:00:40.000Z')
    expect(out.dropped).toEqual([])
  })

  it('keeps a local note edited after the server save', () => {
    const mine = { ...base(), note: 'offline newer', updatedAt: '2026-12-30T12:00:40.000Z' }
    const theirs = { ...base(), note: 'server older', updatedAt: '2026-12-30T12:00:20.000Z' }
    const out = preferNewerSameField({
      base: base(),
      mine,
      theirs,
      merged: { ...mine },
      stamps: { note: { at: '2026-12-30T12:00:40.000Z', value: JSON.stringify(mine.note) } },
      serverAt: '2026-12-30T12:00:20.000Z',
      baseClock: { serverAt: '2026-12-30T12:00:00.000Z', seenAt: '2026-12-30T12:00:00.000Z' },
    })
    expect((out.merged as { note: string }).note).toBe('offline newer')
    expect(out.dropped).toEqual([])
  })

  it('keeps both sides when they edited different fields', () => {
    const mine = { ...base(), note: 'note from S1' }
    const theirs = { ...base(), title: 'title from S2' }
    const merged = { ...base(), note: 'note from S1', title: 'title from S2' }
    const out = preferNewerSameField({
      base: base(),
      mine,
      theirs,
      merged,
      stamps: { note: { at: '2026-12-30T12:00:10.000Z', value: JSON.stringify(mine.note) } },
      serverAt: '2026-12-30T12:00:26.000Z',
    })
    expect(out.merged).toMatchObject({ note: 'note from S1', title: 'title from S2' })
    expect(out.dropped).toEqual([])
  })

  it('treats a later local edit as newer even when the device clock is behind', () => {
    // Device clock is 5 minutes behind the server. Elapsed time still orders the edits.
    expect(localEditIsNewer(
      '2026-12-30T11:55:40.000Z',
      '2026-12-30T12:00:20.000Z',
      { serverAt: '2026-12-30T12:00:00.000Z', seenAt: '2026-12-30T11:55:00.000Z' },
    )).toBe(true)
    expect(localEditIsNewer(
      '2026-12-30T11:55:10.000Z',
      '2026-12-30T12:00:26.000Z',
      { serverAt: '2026-12-30T12:00:00.000Z', seenAt: '2026-12-30T11:55:00.000Z' },
    )).toBe(false)
  })
})
