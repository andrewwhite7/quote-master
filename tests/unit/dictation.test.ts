import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DICTATE_MAX_MS, MSG, TranscribeFailure, createDictation, formatElapsed, pickMime, type RecorderCtor } from '../../app/utils/dictation'

let stopped = 0
const track = { stop: () => { stopped++ } }
const stream = { getTracks: () => [track] } as unknown as MediaStream
let rec: FakeRecorder
class FakeRecorder {
  static isTypeSupported = (m: string) => m === 'audio/mp4'
  state = 'inactive'; mimeType = 'audio/mp4'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public s: MediaStream, public opts?: { mimeType?: string }) { rec = this }
  start() { this.state = 'recording' }
  stop() { this.state = 'inactive'; this.onstop?.() }
}
const audio = (n = 4000) => ({ data: new Blob([new Uint8Array(n)]) })

function setup(over: { getUserMedia?: () => Promise<MediaStream>, transcribe?: (b: Blob) => Promise<string> } = {}) {
  const log = { states: [] as string[], text: [] as string[], msgs: [] as string[], elapsed: [] as number[] }
  const transcribe = vi.fn(over.transcribe ?? (async () => 'new spring'))
  const d = createDictation(
    { getUserMedia: over.getUserMedia ?? (async () => stream), Recorder: FakeRecorder as unknown as RecorderCtor, transcribe },
    { onState: (s) => log.states.push(s), onText: (t) => log.text.push(t), onMessage: (m) => log.msgs.push(m), onElapsed: (s) => log.elapsed.push(s) },
  )
  return { d, log, transcribe }
}
async function record(d: ReturnType<typeof setup>['d'], ms = 2000, bytes = 4000) {
  await d.start()
  rec.ondataavailable?.(audio(bytes))
  await vi.advanceTimersByTimeAsync(ms)
}

beforeEach(() => {
  vi.useFakeTimers(); stopped = 0
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream }, onLine: true })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('dictation recorder', () => {
  it('records, stops, uploads with the real mime type, and delivers text', async () => {
    const { d, log, transcribe } = setup()
    await record(d)
    d.stop()
    expect(log.states).toEqual(['recording', 'transcribing'])
    await vi.advanceTimersByTimeAsync(0)
    expect(rec.opts?.mimeType).toBe('audio/mp4')
    expect((transcribe.mock.calls[0]![0] as Blob).type).toBe('audio/mp4')
    expect(log.text).toEqual(['new spring'])
    expect(log.states.at(-1)).toBe('idle')
    expect(stopped).toBe(1) // mic released
  })
  it('counts the timer in seconds', async () => {
    const { d, log } = setup()
    await record(d, 3100)
    expect(log.elapsed).toEqual([0, 1, 2, 3])
    expect(formatElapsed(65)).toBe('1:05')
    d.discard()
  })
  it('auto-stops at the max length with a notice and still transcribes', async () => {
    const { d, log, transcribe } = setup()
    await record(d, DICTATE_MAX_MS)
    expect(log.msgs).toContain(MSG.autoStopped)
    expect(transcribe).toHaveBeenCalledTimes(1)
  })
  it('permission denied shows the Settings message and stays idle', async () => {
    const { d, log } = setup({ getUserMedia: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }) } })
    await d.start()
    expect(log.msgs.at(-1)).toBe(MSG.denied)
    expect(d.state).toBe('idle')
  })
  it('no microphone', async () => {
    const { d, log } = setup({ getUserMedia: async () => { throw Object.assign(new Error('x'), { name: 'NotFoundError' }) } })
    await d.start()
    expect(log.msgs.at(-1)).toBe(MSG.noMic)
  })
  it('recording that is too short or silent says so and does not upload', async () => {
    const { d, log, transcribe } = setup()
    await record(d, 2000, 100)
    d.stop()
    expect(log.msgs.at(-1)).toBe(MSG.silent)
    expect(transcribe).not.toHaveBeenCalled()
    expect(d.state).toBe('idle')
  })
  it('server says no speech (empty text): shows the message', async () => {
    const { d, log } = setup({ transcribe: async () => '' })
    await record(d); d.stop(); await vi.advanceTimersByTimeAsync(0)
    expect(log.msgs.at(-1)).toBe(MSG.silent)
    expect(log.text).toEqual([])
  })
  it('network error shows the connection message', async () => {
    const { d, log } = setup({ transcribe: async () => { throw new TranscribeFailure('', 0) } })
    await record(d); d.stop(); await vi.advanceTimersByTimeAsync(0)
    expect(log.msgs.at(-1)).toBe(MSG.network)
  })
  it('shows the server message for not configured', async () => {
    const { d, log } = setup({ transcribe: async () => { throw new TranscribeFailure('Dictation isn’t configured', 503) } })
    await record(d); d.stop(); await vi.advanceTimersByTimeAsync(0)
    expect(log.msgs.at(-1)).toBe('Dictation isn’t configured')
  })
  it('drops a late answer after discard (unmount or re-tap)', async () => {
    let resolve!: (t: string) => void
    const { d, log } = setup({ transcribe: () => new Promise<string>((r) => { resolve = r }) })
    await record(d); d.stop()
    d.discard()
    resolve('stale words'); await vi.advanceTimersByTimeAsync(0)
    expect(log.text).toEqual([])
    expect(d.state).toBe('idle')
  })
  it('drops an older recording’s answer when a new one has started', async () => {
    const resolvers: Array<(t: string) => void> = []
    const { d, log } = setup({ transcribe: () => new Promise<string>((r) => { resolvers.push(r) }) })
    await record(d); d.stop()
    d.discard()
    await record(d); d.stop()
    resolvers[0]!('old'); resolvers[1]!('new'); await vi.advanceTimersByTimeAsync(0)
    expect(log.text).toEqual(['new'])
  })
  it('pagehide/visibility discard: releases the mic and never uploads', async () => {
    const { d, log, transcribe } = setup()
    await record(d)
    d.discard()
    expect(stopped).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(transcribe).not.toHaveBeenCalled()
    expect(log.text).toEqual([])
    expect(d.state).toBe('idle')
  })
  it('discard while the permission prompt is open releases the stream when it arrives', async () => {
    let grant!: (s: MediaStream) => void
    const { d } = setup({ getUserMedia: () => new Promise<MediaStream>((r) => { grant = r }) })
    const p = d.start()
    d.discard()
    grant(stream); await p
    expect(stopped).toBe(1)
    expect(d.state).toBe('idle')
  })
  it('pickMime prefers a supported type and falls back to the browser default', () => {
    expect(pickMime(FakeRecorder as unknown as RecorderCtor)).toBe('audio/mp4')
    expect(pickMime(undefined)).toBe('')
  })
})
