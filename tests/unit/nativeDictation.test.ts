import { describe, expect, it, vi } from 'vitest'
import { createNativeRecognition, nativeErrorCode, nativeMicPermission, type NativeSpeech } from '../../app/utils/nativeDictation'
import { createDictation } from '../../app/utils/dictateSession'

function fake(over: Partial<Record<keyof NativeSpeech, unknown>> = {}) {
  return {
    checkPermissions: vi.fn(async () => ({ speechRecognition: 'granted' })),
    requestPermissions: vi.fn(async () => ({ speechRecognition: 'granted' })),
    available: vi.fn(async () => ({ available: true })),
    start: vi.fn(async () => ({ matches: ['the spring is broken'] })),
    stop: vi.fn(async () => {}),
    ...over,
  } as unknown as NativeSpeech
}
const flush = () => new Promise(r => setTimeout(r, 0))

function run(p: NativeSpeech) {
  const log = { text: [] as string[], listening: [] as boolean[], problems: [] as string[] }
  const d = createDictation(createNativeRecognition(async () => p), {
    onText: t => log.text.push(t),
    onListening: on => log.listening.push(on),
    onProblem: (k, e) => log.problems.push(e ? `${k}:${e}` : k),
  })
  return { d, log }
}

describe('native dictation', () => {
  it('delivers a sentence and goes idle', async () => {
    const { d, log } = run(fake())
    d.start()
    await flush()
    expect(log.text).toEqual(['The spring is broken.'])
    expect(log.listening).toEqual([true, false])
  })

  it('maps a denied permission to not-allowed', async () => {
    const p = fake({
      checkPermissions: vi.fn(async () => ({ speechRecognition: 'prompt' })),
      requestPermissions: vi.fn(async () => ({ speechRecognition: 'denied' })),
    })
    const { d, log } = run(p)
    d.start()
    await flush()
    expect(log.problems).toEqual(['error:not-allowed'])
    expect(p.start).not.toHaveBeenCalled()
  })

  it('requests permission only when not already granted', async () => {
    const p = fake()
    run(p).d.start()
    await flush()
    expect(p.requestPermissions).not.toHaveBeenCalled()
  })

  it('abort releases the mic and silences callbacks', async () => {
    let finish!: (v: { matches: string[] }) => void
    const p = fake({ start: vi.fn(() => new Promise((r) => { finish = r as typeof finish })) })
    const { d, log } = run(p)
    d.start()
    await flush()
    d.abort()
    finish({ matches: ['late words'] })
    await flush()
    expect(p.stop).toHaveBeenCalled()
    expect(log.text).toEqual([])
    expect(log.listening).toEqual([true, false])
  })

  it('maps plugin errors and permission state', async () => {
    expect(nativeErrorCode(new Error('No speech detected'))).toBe('no-speech')
    expect(nativeErrorCode(new Error('Permission denied'))).toBe('not-allowed')
    expect(nativeErrorCode(new Error('boom'))).toBe('error')
    expect(await nativeMicPermission(async () => fake({ checkPermissions: async () => ({ speechRecognition: 'denied' }) }))).toBe('denied')
    expect(await nativeMicPermission(async () => fake({ checkPermissions: async () => ({ speechRecognition: 'prompt-with-rationale' }) }))).toBe('prompt')
  })
})
