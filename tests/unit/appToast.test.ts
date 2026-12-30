import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const added: any[] = []
const removed: any[] = []
let n = 0
vi.stubGlobal('useToast', () => ({
  add: (t: any) => { const id = `t${++n}`; added.push({ ...t, id }); return { id } },
  remove: (id: any) => removed.push(id),
}))
const { ERROR_TOAST_MS, inferToastKind, resetAppToast, useAppToast } = await import('../../app/composables/useAppToast')

beforeEach(() => { added.length = 0; removed.length = 0; resetAppToast(); vi.useFakeTimers() })
afterEach(() => { resetAppToast(); vi.useRealTimers() })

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
  it('keeps errors and offline notices up for 6s with a close button', () => {
    const t = useAppToast()
    t.show('Could not save that mark')
    t.show("Saved on this device. It uploads when there's signal.")
    expect(inferToastKind('Could not save that mark')).toBe('error')
    expect(inferToastKind("Saved on this device. It uploads when there's signal.")).toBe('notice')
    expect(added[0].duration).toBe(ERROR_TOAST_MS)
    expect(added[0].close).toBeTruthy()
    expect(added[1].duration).toBe(ERROR_TOAST_MS)
    expect(added[1].close).toBeTruthy()
  })
  it('does not let a success toast replace an unread error', () => {
    const t = useAppToast()
    const err = t.show('Could not copy. Open the quote and copy the link there.')
    t.show('Saved')
    expect(added).toHaveLength(1)
    expect(added[0].title).toMatch(/Could not copy/)
    vi.advanceTimersByTime(ERROR_TOAST_MS)
    expect(removed).toContain(err)
    expect(added.at(-1).title).toBe('Saved')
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
  it('a newer error replaces an earlier error immediately', () => {
    const t = useAppToast()
    t.show('Could not save')
    t.show('Could not send the confirmation email')
    expect(added.at(-1).title).toBe('Could not send the confirmation email')
  })
  it('ms 0 stays until dismissed and has a close button', () => {
    const id = useAppToast().show('Sync problem', undefined, 0)
    expect(added[0].close).toBeTruthy()
    vi.advanceTimersByTime(60_000)
    expect(removed).not.toContain(id)
  })
  it('dismiss of a queued id drops the queue and leaves the error showing', () => {
    const t = useAppToast()
    const err = t.show('Could not copy. Open the quote and copy the link there.')
    const queued = t.show('Saved')
    expect(queued).not.toBe(err)
    expect(added).toHaveLength(1)
    t.dismiss(queued)
    expect(removed).not.toContain(err)
    vi.advanceTimersByTime(ERROR_TOAST_MS)
    expect(removed).toContain(err)
    expect(added.map((a) => a.title)).toEqual(['Could not copy. Open the quote and copy the link there.'])
  })
  it('shows an Undo toast immediately while an error is up', () => {
    const t = useAppToast()
    const err = t.show('Could not save that mark')
    const undo = t.show('Item removed', { label: 'Undo', run: () => {} })
    expect(undo).not.toBe(err)
    expect(added.at(-1).title).toBe('Item removed')
    expect(added.at(-1).actions).toBeTruthy()
    expect(removed).toContain(err)
  })
  it('shows a success toast immediately during a sticky notice', () => {
    const t = useAppToast()
    const sticky = t.show('Phone storage is full. Keep the app open until this change uploads, or it could be lost.', { kind: 'notice', ms: 0 })
    t.show('Saved')
    expect(added.at(-1).title).toBe('Saved')
    expect(removed).toContain(sticky)
  })
})
