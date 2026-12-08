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
  constructor() { last = this }
  start() {}
  stop() {}
  abort() { this.aborted = true }
}

function setup() {
  const log = { text: [] as string[], listening: [] as boolean[], problems: [] as string[] }
  const d = createDictation(FakeRec, {
    onText: (t) => log.text.push(t),
    onListening: (on) => log.listening.push(on),
    onProblem: (k, e) => log.problems.push(e ? `${k}:${e}` : k),
  })
  return { d, log }
}
const res = (...r: Array<[string, boolean]>) => r.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('dictation session', () => {
  it('stops and reports when the recognizer never fires anything', () => {
    const { d, log } = setup()
    d.start()
    vi.advanceTimersByTime(DICTATE_WATCHDOG_MS)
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

  it('hard-stops at the max duration', () => {
    const { d, log } = setup()
    d.start()
    last.onstart?.()
    vi.advanceTimersByTime(DICTATE_MAX_MS)
    expect(log.problems).toEqual(['toolong'])
    expect(log.listening.at(-1)).toBe(false)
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
})
