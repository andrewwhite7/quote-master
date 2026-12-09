import { describe, expect, it } from 'vitest'
import { listedOptions, optionTotal } from '../../app/utils/helpers'

describe('listedOptions', () => {
  it('treats a missing list as no options and drops a null entry', () => {
    expect(listedOptions(undefined)).toEqual([])
    expect(listedOptions(null)).toEqual([])
    expect(listedOptions([null, { name: 'Bare' }])).toEqual([{ name: 'Bare' }])
  })

  it('prices an option that has items and skips one that does not', () => {
    const opts = listedOptions<{ items?: { qty: number, price: number }[] }>([
      null,
      { name: 'Bare' },
      { items: [{ qty: 2, price: 10 }] },
    ])
    const priced = opts.filter((o) => Array.isArray(o.items))
    expect(priced.map((o) => optionTotal({ items: o.items! }))).toEqual([20])
  })
})
