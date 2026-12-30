import { describe, it, expect, vi, beforeEach } from 'vitest'
import { restoreLine } from '../../app/utils/lineUndo'
import type { LineItem } from '../../app/utils/types'

const added: any[] = []
const removed: any[] = []
let n = 0
vi.stubGlobal('useToast', () => ({
  add: (t: any) => { const id = `t${++n}`; added.push({ ...t, id }); return { id } },
  remove: (id: any) => removed.push(id),
}))
const { resetAppToast, useAppToast } = await import('../../app/composables/useAppToast')

const line = (id: string): LineItem => ({ id, name: id, qty: 2, price: 10, cost: 4, addedBy: 'u1' })

beforeEach(() => { added.length = 0; removed.length = 0; resetAppToast() })

describe('dismissing the undo toast when leaving the quote', () => {
  it('removes the toast that is still showing', () => {
    const t = useAppToast()
    const id = t.show('Item removed', { label: 'Undo', run: () => {} })
    t.dismiss(id)
    expect(removed).toEqual([id])
  })
  it("leaves a newer toast alone", () => {
    const t = useAppToast()
    const old = t.show('Item removed', { label: 'Undo', run: () => {} })
    t.show('Saved')
    removed.length = 0
    t.dismiss(old)
    expect(removed).toEqual([])
  })
  it('ignores an undefined id', () => {
    const t = useAppToast()
    t.dismiss(undefined)
    expect(removed).toEqual([])
  })
})

describe('Undo restores the line in place', () => {
  it('puts back every field at the same position', () => {
    const items = [line('a'), line('c')]
    expect(restoreLine(items, line('b'), 1)).toBe(true)
    expect(items.map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(items[1]).toEqual(line('b'))
  })
  it('clamps the position and refuses a double Undo', () => {
    const items = [line('a')]
    expect(restoreLine(items, line('b'), 9)).toBe(true)
    expect(restoreLine(items, line('b'), 0)).toBe(false)
    expect(items.map((x) => x.id)).toEqual(['a', 'b'])
  })
})
