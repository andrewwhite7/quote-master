import { describe, expect, it } from 'vitest'
import { merge3, sameJson } from '../../app/utils/merge3'

const quote = () => ({
  id: 'q1',
  note: 'base note',
  customer: { name: 'Jane', phone: '' },
  options: [
    { id: 'o1', name: 'Good', items: [{ id: 'i1', name: 'Pump', qty: 1, price: 100 }] },
    { id: 'o2', name: 'Better', items: [{ id: 'i2', name: 'Valve', qty: 1, price: 50 }] },
  ],
})

describe('merge3', () => {
  it('keeps changes each side made to different fields', () => {
    const base = quote()
    const mine = quote(); mine.customer.phone = '214-555-0100'
    const theirs = quote(); theirs.options[1]!.items[0]!.qty = 3
    const out = merge3(base, mine, theirs) as ReturnType<typeof quote>
    expect(out.customer.phone).toBe('214-555-0100')
    expect(out.options[1]!.items[0]!.qty).toBe(3)
  })

  it('takes the server copy when this device changed nothing', () => {
    const theirs = quote(); theirs.note = 'office note'
    expect(merge3(quote(), quote(), theirs)).toEqual(theirs)
  })

  it('this device wins where both changed the same value', () => {
    const mine = quote(); mine.note = 'phone note'
    const theirs = quote(); theirs.note = 'office note'
    expect((merge3(quote(), mine, theirs) as { note: string }).note).toBe('phone note')
  })

  it('keeps items added on either side, in place', () => {
    const mine = quote(); mine.options[0]!.items.push({ id: 'i3', name: 'Mine', qty: 1, price: 1 })
    const theirs = quote(); theirs.options[0]!.items.unshift({ id: 'i4', name: 'Theirs', qty: 1, price: 1 })
    const out = merge3(quote(), mine, theirs) as ReturnType<typeof quote>
    expect(out.options[0]!.items.map((i) => i.id)).toEqual(['i4', 'i1', 'i3'])
  })

  it('an item removed on one side stays removed, unless the other side edited it', () => {
    const mine = quote(); mine.options.splice(1, 1)
    expect((merge3(quote(), mine, quote()) as ReturnType<typeof quote>).options.map((o) => o.id)).toEqual(['o1'])
    const theirs = quote(); theirs.options[1]!.name = 'Best'
    expect((merge3(quote(), mine, theirs) as ReturnType<typeof quote>).options.map((o) => o.id)).toEqual(['o1', 'o2'])
  })

  it('ignores key order', () => {
    expect(sameJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true)
    const reordered = { options: quote().options, customer: quote().customer, note: 'base note', id: 'q1' }
    const mine = quote(); mine.note = 'mine'
    expect((merge3(quote(), mine, reordered) as { note: string }).note).toBe('mine')
  })
})
