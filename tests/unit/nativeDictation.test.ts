import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginListenerHandle } from '@capacitor/core'
import { dictateProblem, nativeProblemNote } from '../../app/utils/dictate'
import { createDictation } from '../../app/utils/dictateSession'
import {
  NATIVE_STOP_GRACE_MS,
  createNativeRecognition,
  nativeErrorCode,
  nativeMicPermission,
  transcriptFromPartial,
  type NativeSpeech,
} from '../../app/utils/nativeDictation'

type Handler = (event: Record<string, unknown>) => void
type StartOptions = { language?: string, partialResults?: boolean, popup?: boolean, addPunctuation?: boolean }

/**
 * Models @capgo/capacitor-speech-recognition@9.0.0 on iOS:
 * - partialResults false: start() stays pending, and stop() rejects it. The
 *   final transcript is not delivered.
 * - partialResults true: start() resolves immediately, hypotheses arrive on
 *   partialResults, and stop() emits the last hypothesis then listeningState stopped.
 */
function iosPlugin(over: {
  permission?: string
  afterRequest?: string
  available?: boolean
  checkThrows?: Error
  startThrows?: Error
  /** When set, stop() never settles and does not emit events. */
  hangStop?: boolean
  cached?: string
} = {}) {
  const listeners: Record<string, Set<Handler>> = {
    partialResults: new Set(),
    listeningState: new Set(),
    error: new Set(),
    audioLevel: new Set(),
  }
  const removed: string[] = []
  let last = ''
  let partialResults = false
  let rejectStart: ((e: Error) => void) | undefined
  let ended = false
  const starts: StartOptions[] = []

  const emit = (event: string, payload: Record<string, unknown>) => {
    for (const cb of [...(listeners[event] ?? [])]) cb(payload)
  }
  const end = (extra: Record<string, unknown> = {}) => {
    if (ended) return
    ended = true
    emit('listeningState', { state: 'stopped', status: 'stopped', reason: 'userStop', ...extra })
  }

  const plugin = {
    starts,
    removed,
    checkPermissions: vi.fn(async () => {
      if (over.checkThrows) throw over.checkThrows
      return { speechRecognition: over.permission ?? 'granted' }
    }),
    requestPermissions: vi.fn(async () => ({ speechRecognition: over.afterRequest ?? 'granted' })),
    available: vi.fn(async () => ({ available: over.available ?? true })),
    getLastPartialResult: vi.fn(async () => {
      const text = over.cached ?? last
      return { available: !!text, text, matches: text ? [text] : [] }
    }),
    addListener: vi.fn(async (event: string, cb: Handler): Promise<PluginListenerHandle> => {
      listeners[event]?.add(cb)
      return { remove: async () => { listeners[event]?.delete(cb); removed.push(event) } }
    }),
    start: vi.fn(async (options?: StartOptions) => {
      if (over.startThrows) throw over.startThrows
      const opts = options ?? {}
      starts.push(opts)
      partialResults = !!opts.partialResults
      if (!partialResults) {
        return new Promise<{ matches?: string[] }>((_resolve, reject) => { rejectStart = reject })
      }
      queueMicrotask(() => emit('listeningState', { state: 'started', status: 'started' }))
      return {}
    }),
    stop: vi.fn(async () => {
      if (over.hangStop) return new Promise<void>(() => {})
      if (!partialResults) {
        rejectStart?.(new Error('Recognition stopped before final results were produced.'))
        rejectStart = undefined
        end()
        return
      }
      // Legacy path: endAudio() produces a final hypothesis, then the session stops.
      if (last) emit('partialResults', { matches: [last] })
      end()
    }),
    emitPartial(text: string, extra: Record<string, unknown> = {}) {
      if (text.trim()) last = text.trim()
      emit('partialResults', { matches: text ? [text] : [], ...extra })
    },
    emitRaw(event: Record<string, unknown>) {
      const text = transcriptFromPartial(event, last)
      if (text.trim()) last = text.trim()
      emit('partialResults', event)
    },
    emitStopped(extra: Record<string, unknown> = {}) { end(extra) },
    emitError(code: string, message: string, sessionId = 1) {
      emit('error', { code, message, sessionId })
    },
    emitLevel(level: number) { emit('audioLevel', { level }) },
    emitFor(event: string, payload: Record<string, unknown>) { emit(event, payload) },
  }
  return plugin
}

const flush = () => new Promise(r => setTimeout(r, 0))

function run(p: NativeSpeech) {
  const log = { text: [] as string[], listening: [] as boolean[], problems: [] as string[], details: [] as Array<string | undefined>, traces: [] as Array<string | undefined> }
  const d = createDictation(createNativeRecognition(async () => p), {
    onText: t => log.text.push(t),
    onListening: on => log.listening.push(on),
    onProblem: (k, e, detail, trace) => {
      log.problems.push(e ? `${k}:${e}` : k)
      log.details.push(detail)
      log.traces.push(trace)
    },
  })
  return { d, log }
}

afterEach(() => { vi.useRealTimers() })

describe('transcriptFromPartial', () => {
  it('keeps the latest full hypothesis and ignores an empty flush', () => {
    const first = transcriptFromPartial({ matches: ['the spring'] })
    const next = transcriptFromPartial({ matches: ['the spring is broken'] }, first)
    const wiped = transcriptFromPartial({ matches: [''] }, next)
    expect(wiped).toBe('the spring is broken')
  })

  it('joins earlier segments with the current match', () => {
    expect(transcriptFromPartial({ accumulated: 'gate code', matches: ['is 1234'] })).toBe('gate code is 1234')
    expect(transcriptFromPartial({ accumulatedText: 'Gate code is 1234.', matches: ['1234'] })).toBe('Gate code is 1234.')
  })
})

describe('native dictation', () => {
  it('starts with partial results and commits the latest hypothesis on Stop', async () => {
    const p = iosPlugin()
    const { d, log } = run(p)
    d.start()
    await flush()
    expect(p.starts).toEqual([{ language: 'en-US', partialResults: true, popup: false, addPunctuation: true }])
    p.emitPartial('the')
    p.emitPartial('the spring')
    p.emitPartial('the spring is broken')
    d.stop()
    await flush()
    expect(log.text).toEqual(['The spring is broken.'])
    expect(log.problems).toEqual([])
    expect(log.listening).toEqual([true, false])
    expect(p.removed.sort()).toEqual(['audioLevel', 'error', 'listeningState', 'partialResults'])
    expect(p.stop).toHaveBeenCalledOnce()
  })

  it('keeps words already heard when a later partial is empty', async () => {
    const p = iosPlugin()
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitPartial('the spring is broken')
    p.emitPartial('')
    d.stop()
    await flush()
    expect(log.text).toEqual(['The spring is broken.'])
  })

  it('commits segmented text from accumulated plus the current match', async () => {
    const p = iosPlugin()
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitRaw({ accumulated: 'gate code', matches: ['is 1234'] })
    d.stop()
    await flush()
    expect(log.text).toEqual(['Gate code is 1234.'])
  })

  it('still inserts the transcript when Stop rejects the pending start()', async () => {
    const p = iosPlugin()
    let rejectStart: ((e: Error) => void) | undefined
    p.start.mockImplementation(() => new Promise((_resolve, reject) => { rejectStart = reject as (e: Error) => void }))
    p.stop.mockImplementation(async () => {
      rejectStart?.(new Error('Recognition stopped before final results were produced.'))
      p.emitPartial('the spring is broken')
      p.emitStopped()
    })
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitPartial('the spring')
    d.stop()
    await flush()
    expect(log.text).toEqual(['The spring is broken.'])
    expect(log.problems).toEqual([])
  })

  it('reports no-audio when the mic level stayed at zero and nothing came back', async () => {
    const p = iosPlugin()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitFor('listeningState', { state: 'started', sessionId: 1 })
    p.emitLevel(0)
    p.emitLevel(0)
    d.stop()
    await flush()
    expect(log.text).toEqual([])
    expect(log.problems).toEqual(['error:native:no-audio'])
    expect(log.traces[0]).toBe('audio 0.00, partials 0, states started>stopped')
    expect(log.listening).toEqual([true, false])
    expect(p.removed).toHaveLength(4)
    expect(err).toHaveBeenCalledWith('Native dictation trace:', 'native:no-audio', log.traces[0], expect.anything())
    expect(nativeProblemNote('native:no-audio', log.traces[0]))
      .toBe(' (native: no-audio, audio 0.00, partials 0, states started>stopped)')
    expect(dictateProblem('native:no-audio', { requested: true, permission: 'granted', online: true }))
      .toBe('The microphone isn’t picking up sound. Close other apps using the mic (or screen recording) and try again.')
    err.mockRestore()
  })

  it('reports no-transcript when audio arrived but no hypothesis did', async () => {
    const p = iosPlugin()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitLevel(0.05)
    p.emitLevel(0.31)
    p.emitLevel(0.1)
    d.stop()
    await flush()
    expect(log.problems).toEqual(['error:native:no-transcript'])
    expect(log.traces[0]).toMatch(/^audio 0\.31, partials 0, states /)
    expect(dictateProblem('native:no-transcript', { requested: true, permission: 'granted', online: true }))
      .toBe('Didn’t catch that. Try again.')
    err.mockRestore()
  })

  it('reports the silence end of a natural stop too', async () => {
    const p = iosPlugin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitStopped({ reason: 'silence' })
    await flush()
    expect(log.problems).toEqual(['error:native:no-audio'])
    vi.restoreAllMocks()
  })

  it('stays quiet when Stop lands before the engine was asked to start', async () => {
    const p = iosPlugin()
    const { d, log } = run(p)
    d.start()
    d.stop()
    await flush()
    expect(log.problems).toEqual([])
    expect(p.start).not.toHaveBeenCalled()
  })

  it('shows a plugin error that arrives after Stop when there is no transcript', async () => {
    const p = iosPlugin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    p.stop.mockImplementation(async () => {
      p.emitError('kAFAssistantErrorDomain_203', 'Retry')
      p.emitStopped({ errorCode: 'kAFAssistantErrorDomain_203' })
    })
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitLevel(0.4)
    d.stop()
    await flush()
    expect(log.problems).toEqual(['error:native:kAFAssistantErrorDomain_203'])
    expect(log.traces[0]).toContain('err kAFAssistantErrorDomain_203')
    vi.restoreAllMocks()
  })

  it('prefers words over an error that arrives after Stop', async () => {
    const p = iosPlugin()
    p.stop.mockImplementation(async () => {
      p.emitPartial('the spring is broken')
      p.emitError('kAFAssistantErrorDomain_203', 'Retry')
      p.emitStopped()
    })
    const { d, log } = run(p)
    d.start()
    await flush()
    d.stop()
    await flush()
    expect(log.text).toEqual(['The spring is broken.'])
    expect(log.problems).toEqual([])
  })

  it('ignores events from an older session after a re-tap', async () => {
    const p = iosPlugin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitFor('listeningState', { state: 'startingListening', sessionId: 2 })
    p.emitFor('partialResults', { matches: ['stale words'], sessionId: 1 })
    p.emitFor('listeningState', { state: 'stopped', sessionId: 1 })
    p.emitFor('error', { code: 'X', message: 'stale', sessionId: 1 })
    await flush()
    expect(log.text).toEqual([])
    expect(log.problems).toEqual([])
    expect(log.listening).toEqual([true])
    p.emitFor('partialResults', { matches: ['fresh words'], sessionId: 2 })
    d.stop()
    await flush()
    expect(log.text).toEqual(['Fresh words.'])
    vi.restoreAllMocks()
  })

  it('commits as soon as Stop rejects a pending start(), without waiting for the grace', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const p = iosPlugin({ hangStop: true })
    let rejectStart: ((e: Error) => void) | undefined
    p.start.mockImplementation(() => new Promise((_resolve, reject) => { rejectStart = reject as (e: Error) => void }))
    const { d, log } = run(p)
    d.start()
    await vi.advanceTimersByTimeAsync(0)
    d.stop()
    rejectStart?.(new Error('Recognition stopped before final results were produced.'))
    await vi.advanceTimersByTimeAsync(10)
    expect(log.problems).toEqual(['error:native:no-audio'])
    expect(NATIVE_STOP_GRACE_MS).toBeGreaterThan(10)
    vi.restoreAllMocks()
  })

  it('removes the audioLevel listener with the others and ignores levels after release', async () => {
    const p = iosPlugin()
    const { d } = run(p)
    d.start()
    await flush()
    p.emitPartial('hello')
    d.stop()
    await flush()
    expect(p.removed).toContain('audioLevel')
    expect(() => p.emitLevel(0.9)).not.toThrow()
  })

  it('ignores a no-speech error that arrives because the user tapped Stop', async () => {
    const p = iosPlugin()
    p.stop.mockImplementation(async () => {
      p.emitError('kAFAssistantErrorDomain_1110', 'No speech detected')
      p.emitPartial('the spring is broken')
      p.emitStopped()
    })
    const { d, log } = run(p)
    d.start()
    await flush()
    d.stop()
    await flush()
    expect(log.text).toEqual(['The spring is broken.'])
    expect(log.problems).toEqual([])
  })

  it('commits on a natural end, and reports it when that end is silence', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const heard = iosPlugin()
    const heardRun = run(heard)
    heardRun.d.start()
    await flush()
    heard.emitPartial('left the gate open')
    heard.emitStopped({ reason: 'results' })
    await flush()
    expect(heardRun.log.text).toEqual(['Left the gate open.'])
    expect(heardRun.log.problems).toEqual([])

    const quiet = iosPlugin()
    const quietRun = run(quiet)
    quietRun.d.start()
    await flush()
    quiet.emitStopped({ reason: 'silence' })
    await flush()
    expect(quietRun.log.text).toEqual([])
    expect(quietRun.log.problems).toEqual(['error:native:no-audio'])
    vi.restoreAllMocks()
  })

  it('falls back to the cached partial when Stop never reports a final event', async () => {
    vi.useFakeTimers()
    const p = iosPlugin({ hangStop: true, cached: 'cached words' })
    const { d, log } = run(p)
    d.start()
    await vi.advanceTimersByTimeAsync(0)
    d.stop()
    await vi.advanceTimersByTimeAsync(NATIVE_STOP_GRACE_MS)
    expect(log.text).toEqual(['Cached words.'])
    expect(log.problems).toEqual([])
    expect(p.getLastPartialResult).toHaveBeenCalled()
  })

  it('maps a denied permission to a native error and does not start', async () => {
    const denied = iosPlugin({ permission: 'denied' })
    const deniedRun = run(denied)
    deniedRun.d.start()
    await flush()
    expect(deniedRun.log.problems).toEqual(['error:native:permission-denied'])
    expect(denied.requestPermissions).not.toHaveBeenCalled()
    expect(denied.start).not.toHaveBeenCalled()
    expect(dictateProblem('native:permission-denied', { requested: true, permission: 'denied', online: true }))
      .toBe('Allow the microphone and speech recognition in Settings > SquatchFlow.')

    const asked = iosPlugin({ permission: 'prompt', afterRequest: 'denied' })
    const askedRun = run(asked)
    askedRun.d.start()
    await flush()
    expect(asked.requestPermissions).toHaveBeenCalledOnce()
    expect(asked.start).not.toHaveBeenCalled()
    expect(askedRun.log.problems).toEqual(['error:native:permission-denied'])
  })

  it('does not treat an unresolved permission prompt as granted', async () => {
    const p = iosPlugin({ permission: 'prompt', afterRequest: 'prompt' })
    const { d, log } = run(p)
    d.start()
    await flush()
    expect(p.start).not.toHaveBeenCalled()
    expect(log.problems).toEqual(['error:native:permission-prompt'])
    expect(dictateProblem('native:permission-prompt', { requested: true, permission: 'prompt', online: true }))
      .toBe('Allow the microphone and speech recognition to dictate.')
    expect(nativeProblemNote('native:permission-prompt')).toBe(' (native: permission-prompt)')
  })

  it('requests permission only when it is not already granted', async () => {
    const p = iosPlugin()
    run(p).d.start()
    await flush()
    expect(p.requestPermissions).not.toHaveBeenCalled()
  })

  it('surfaces a missing plugin, a dead recognizer, and an audio-engine failure', async () => {
    const missing = iosPlugin({ checkThrows: new Error('"SpeechRecognition" plugin is not implemented on ios') })
    const missingRun = run(missing)
    missingRun.d.start()
    await flush()
    expect(missingRun.log.problems).toEqual(['error:native:unavailable'])
    expect(missingRun.log.details[0]).toMatch(/not implemented on ios/)
    expect(dictateProblem('native:unavailable', { requested: true, permission: 'granted', online: true }))
      .toBe('Dictation isn’t available in this app.')

    const down = iosPlugin({ available: false })
    const downRun = run(down)
    downRun.d.start()
    await flush()
    expect(down.start).not.toHaveBeenCalled()
    expect(downRun.log.problems).toEqual(['error:native:service-not-allowed'])

    const audio = iosPlugin()
    const audioRun = run(audio)
    audioRun.d.start()
    await flush()
    audio.emitError('AUDIO_ENGINE_START_FAILED', 'Unable to start audio engine: busy')
    await flush()
    expect(audioRun.log.problems).toEqual(['error:native:audio-engine'])
    expect(audioRun.log.details).toEqual(['Unable to start audio engine: busy'])
    expect(audio.removed).toHaveLength(4)
    expect(dictateProblem('native:audio-engine', { requested: true, permission: 'granted', online: false }))
      .toBe('The microphone couldn’t start. Try again.')
    expect(nativeProblemNote('native:audio-engine')).toBe(' (native: audio-engine)')
  })

  it('surfaces a start() failure after listeners are attached, then removes them', async () => {
    const p = iosPlugin({ startThrows: new Error('Unable to start audio engine: interrupted') })
    const { d, log } = run(p)
    d.start()
    await flush()
    expect(log.problems).toEqual(['error:native:audio-engine'])
    expect(p.removed.sort()).toEqual(['audioLevel', 'error', 'listeningState', 'partialResults'])
  })

  it('removes a listener that resolves after abort', async () => {
    const p = iosPlugin()
    const original = p.addListener.getMockImplementation()!
    let releaseListen: (() => void) | undefined
    let calls = 0
    p.addListener.mockImplementation(async (event: string, cb: (payload: Record<string, unknown>) => void) => {
      calls++
      if (calls === 2) await new Promise<void>(resolve => { releaseListen = resolve })
      return original(event, cb)
    })
    const { d, log } = run(p)
    d.start()
    await flush()
    d.abort()
    releaseListen?.()
    await flush()
    p.emitPartial('after abort')
    p.emitStopped()
    await flush()
    expect(log.text).toEqual([])
    expect(p.removed.sort()).toEqual(['listeningState', 'partialResults'])
    expect(p.start).not.toHaveBeenCalled()
  })

  it('abort releases the mic, drops late words, and removes listeners', async () => {
    const p = iosPlugin()
    let releaseStart: (() => void) | undefined
    p.start.mockImplementation(() => new Promise((resolve) => { releaseStart = () => resolve({}) }))
    const { d, log } = run(p)
    d.start()
    await flush()
    p.emitPartial('late words')
    d.abort()
    releaseStart?.()
    p.emitPartial('even later')
    p.emitStopped()
    await flush()
    expect(p.stop).toHaveBeenCalled()
    expect(log.text).toEqual([])
    expect(log.listening).toEqual([true, false])
    expect(p.removed).toHaveLength(4)
  })

  it('maps plugin errors and permission state', async () => {
    expect(nativeErrorCode(new Error('No speech detected'))).toBe('no-speech')
    expect(nativeErrorCode(new Error('Permission denied'))).toBe('native:permission-denied')
    expect(nativeErrorCode(new Error('User denied microphone access.'))).toBe('native:mic-denied')
    expect(nativeErrorCode(new Error('Missing speech recognition permission.'))).toBe('native:speech-denied')
    expect(nativeErrorCode(new Error('Recognition stopped before final results were produced.'))).toBe('aborted')
    expect(nativeErrorCode(new Error('"SpeechRecognition" plugin is not implemented on ios'))).toBe('native:unavailable')
    expect(nativeErrorCode({ code: 'AUDIO_SESSION_FAILED', message: 'Failed to configure audio session: busy' })).toBe('native:audio-session')
    expect(nativeErrorCode(new Error('boom'))).toBe('native:error')
    expect(nativeProblemNote('native:error')).toBe(' (native: error)')
    expect(nativeProblemNote('no-speech')).toBe('')
    expect(await nativeMicPermission(async () => iosPlugin({ permission: 'denied' }) as unknown as NativeSpeech)).toBe('denied')
    expect(await nativeMicPermission(async () => iosPlugin({ permission: 'prompt-with-rationale' }) as unknown as NativeSpeech)).toBe('prompt')
    expect(await nativeMicPermission(async () => iosPlugin({ checkThrows: new Error('nope') }) as unknown as NativeSpeech)).toBe('unknown')
  })
})
