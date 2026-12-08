import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDictation, DICTATE_MAX_MS, DICTATE_WATCHDOG_MS, finalText, type Recognition } from '../../app/utils/dictateSession'

let last: FakeRec
class FakeRec implements Recognition {
  lang = ''; interimResults = true; continuous = true
  onstart: Recognition['onstart'] = null
  onresult: Recognition['onresult'] = null
  onend: Recognition['onend'] = null
  onerror: Recognition['onerror'] = null
  aborted = false
  onaudiostart: Recognition['onaudiostart'] = null
  onspeechstart: Recognition['onspeechstart'] = null
  constructor() { last = this }
  start() {}
  stop() {}
  abort() { this.aborted = true }
}

function setup(permissionPending?: () => boolean) {
  const log = { text: [] as string[], listening: [] as boolean[], problems: [] as string[] }
  const d = createDictation(FakeRec, {
    onText: (t) => log.text.push(t),
    onListening: (on) => log.listening.push(on),
    onProblem: (k, e) => log.problems.push(e ? `${k}:${e}` : k),
    permissionPending,
  })
  return { d, log }
}
const res = (...r: Array<[string, boolean]>) => r.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('dictation session', () => {
  it('stops and reports when the recognizer never fires anything', async () => {
    const { d, log } = setup()
    d.start()
    await vi.advanceTimersByTimeAsync(DICTATE_WATCHDOG_MS)
    expect(log.listening).toEqual([true, false])
    expect(log.problems).toEqual(['silent'])
    expect(last.aborted).toBe(true)
    expect(d.active).toBe(false)
  })

  it('does not trip the watchdog once the session has started', () => {
    const { d, log } = setup()
    d.start()
    last.onstart?.()
    vi.advanceTimersByTime(DICTATE_WATCHDOG_MS + 1000)
    expect(log.problems).toEqual([])
    expect(d.active).toBe(true)
  })

  it('at the max duration, goes idle but still delivers the last words', () => {
    const { d, log } = setup()
    d.start()
    const r = last
    r.onstart?.()
    vi.advanceTimersByTime(DICTATE_MAX_MS)
    expect(log.problems).toEqual(['toolong'])
    expect(log.listening).toEqual([true, false])
    r.onresult?.({ results: res(['last words', true]) })
    expect(log.text).toEqual(['Last words.'])
    r.onend?.()
    expect(log.listening).toEqual([true, false])
    expect(d.active).toBe(false)
  })

  it('stop goes idle immediately and ends once on onend', () => {
    const { d, log } = setup()
    d.start()
    const r = last
    d.stop()
    expect(log.listening).toEqual([true, false])
    r.onresult?.({ results: res(['one more thing', true]) })
    expect(log.text).toEqual(['One more thing.'])
    r.onend?.()
    expect(log.listening).toEqual([true, false])
    expect(log.problems).toEqual([])
    expect(d.active).toBe(false)
  })

  it('stop without onend releases after 3 s with no problem', () => {
    const { d, log } = setup()
    d.start()
    last.onstart?.()
    d.stop()
    expect(d.active).toBe(true)
    vi.advanceTimersByTime(3000)
    expect(d.active).toBe(false)
    expect(last.aborted).toBe(true)
    expect(log.listening).toEqual([true, false])
    expect(log.problems).toEqual([])
  })

  it('abort with no active session does not touch listening', () => {
    const { d, log } = setup()
    d.abort()
    expect(log.listening).toEqual([])
  })

  it('abort (tab hidden, unmount) clears listening and detaches handlers', () => {
    const { d, log } = setup()
    d.start()
    const r = last
    d.abort()
    expect(log.listening).toEqual([true, false])
    expect(r.aborted).toBe(true)
    expect(r.onresult).toBeNull()
    expect(r.onend).toBeNull()
    vi.advanceTimersByTime(DICTATE_MAX_MS)
    expect(log.problems).toEqual([])
  })

  it('adds final results once, ignores interim ones', () => {
    const { d, log } = setup()
    d.start()
    last.onresult?.({ results: res(['the spring is broken', false]) })
    expect(log.text).toEqual([])
    last.onresult?.({ results: res(['the spring is broken', true]) })
    last.onresult?.({ resultIndex: 0, results: res(['the spring is broken', true]) })
    expect(log.text).toEqual(['The spring is broken.'])
  })

  it('clears listening on end and on error; aborted stays quiet', () => {
    const a = setup()
    a.d.start(); last.onend?.()
    expect(a.log.listening).toEqual([true, false])

    const b = setup()
    b.d.start(); last.onerror?.({ error: 'no-speech' })
    expect(b.log.listening).toEqual([true, false])
    expect(b.log.problems).toEqual(['error:no-speech'])

    const c = setup()
    c.d.start(); last.onerror?.({ error: 'aborted' })
    expect(c.log.problems).toEqual([])
  })

  it('a new tap drops the old recognizer', () => {
    const { d } = setup()
    d.start()
    const old = last
    d.start()
    expect(old.aborted).toBe(true)
    expect(last).not.toBe(old)
  })

  it('finalText skips interim results', () => {
    expect(finalText(res(['a', true], ['b', false], ['c', true]))).toBe('a c')
  })

  it('keeps waiting while the permission prompt is open, then reports', async () => {
    let pending = true
    const { d, log } = setup(() => pending)
    d.start()
    await vi.advanceTimersByTimeAsync(DICTATE_WATCHDOG_MS * 3)
    expect(log.problems).toEqual([])
    expect(d.active).toBe(true)
    pending = false
    await vi.advanceTimersByTimeAsync(DICTATE_WATCHDOG_MS)
    expect(log.problems).toEqual(['silent'])
    expect(d.active).toBe(false)
  })

  it('a pending-permission check does not report after Stop', async () => {
    const { d, log } = setup(() => false)
    d.start()
    await vi.advanceTimersByTimeAsync(DICTATE_WATCHDOG_MS - 1)
    d.stop()
    await vi.advanceTimersByTimeAsync(1)
    expect(log.problems).toEqual([])
  })

  it('no problem for a trailing no-speech error after Stop', () => {
    const { d, log } = setup()
    d.start()
    const r = last
    d.stop()
    r.onerror?.({ error: 'no-speech' })
    expect(log.problems).toEqual([])
    expect(d.active).toBe(false)
    expect(log.listening).toEqual([true, false])
  })

  it('no problem for a trailing error after the max duration', () => {
    const { d, log } = setup()
    d.start()
    const r = last
    r.onstart?.()
    vi.advanceTimersByTime(DICTATE_MAX_MS)
    r.onerror?.({ error: 'no-speech' })
    expect(log.problems).toEqual(['toolong'])
  })

  it('re-tap during the stop grace lets the old recognizer deliver its last words', () => {
    const { d, log } = setup()
    d.start()
    const old = last
    d.stop()
    d.start()
    const next = last
    expect(next).not.toBe(old)
    expect(old.aborted).toBe(false)
    old.onresult?.({ results: res(['late words', true]) })
    expect(log.text).toEqual(['Late words.'])
    old.onend?.()
    expect(old.aborted).toBe(true)
    expect(d.active).toBe(true)
    expect(log.listening).toEqual([true, false, true])
  })

  it('a drained recognizer is dropped after 3 s, and by abort', () => {
    const a = setup()
    a.d.start()
    const old = last
    a.d.stop()
    a.d.start()
    vi.advanceTimersByTime(3000)
    expect(old.aborted).toBe(true)

    const b = setup()
    b.d.start()
    const old2 = last
    b.d.stop()
    b.d.start()
    b.d.abort()
    expect(old2.aborted).toBe(true)
    expect(last.aborted).toBe(true)
  })
})
