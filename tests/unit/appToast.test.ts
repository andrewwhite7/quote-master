import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const added: any[] = []
const removed: any[] = []
let n = 0
vi.stubGlobal('useToast', () => ({
  add: (t: any) => { const id = `t${++n}`; added.push({ ...t, id }); return { id } },
  remove: (id: any) => removed.push(id),
}))
const { useAppToast } = await import('../../app/composables/useAppToast')

beforeEach(() => { added.length = 0; removed.length = 0; vi.useFakeTimers() })
afterEach(() => { useAppToast().show('reset', undefined, 0); vi.useRealTimers() })

describe('useAppToast timing', () => {
  it('uses 5s for action toasts and 2.4s otherwise, with a close button on actions', () => {
    const t = useAppToast()
    t.show('Quote deleted', { label: 'Undo', run: () => {} })
    t.show('Saved')
    expect(added[0].duration).toBe(5000)
    expect(added[0].close).toBeTruthy()
    expect(added[1].duration).toBe(2400)
    expect(added[1].close).toBe(false)
  })
  it('auto-dismisses on our own timer', () => {
    const id = useAppToast().show('Quote deleted', { label: 'Undo', run: () => {} })
    vi.advanceTimersByTime(4999)
    expect(removed).not.toContain(id)
    vi.advanceTimersByTime(1)
    expect(removed).toContain(id)
  })
  it('Undo dismisses at once and runs the action once', () => {
    const run = vi.fn()
    const id = useAppToast().show('Quote deleted', { label: 'Undo', run })
    added[0].actions[0].onClick()
    added[0].actions[0].onClick()
    expect(run).toHaveBeenCalledTimes(1)
    expect(removed.filter((r) => r === id)).toHaveLength(1)
    vi.advanceTimersByTime(10_000)
    expect(removed.filter((r) => r === id)).toHaveLength(1)
  })
  it('replacing a toast cancels the old timer', () => {
    const t = useAppToast()
    const a = t.show('one')
    vi.advanceTimersByTime(2000)
    const b = t.show('two')
    removed.length = 0
    vi.advanceTimersByTime(500)
    expect(removed).not.toContain(b)
    expect(removed).not.toContain(a)
    vi.advanceTimersByTime(1900)
    expect(removed).toEqual([b])
  })
  it('ms 0 stays until dismissed and has a close button', () => {
    const id = useAppToast().show('Sync problem', undefined, 0)
    expect(added[0].close).toBeTruthy()
    vi.advanceTimersByTime(60_000)
    expect(removed).not.toContain(id)
  })
})
