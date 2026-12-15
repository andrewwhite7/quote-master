import { describe, expect, it, vi } from 'vitest'
import { handleTranscribe, type TranscribeDeps, type TranscribeRequest } from '../../server/utils/transcribe'
import { MAX_AUDIO_BYTES, TranscribeError, audioExtension, openAiTranscriber } from '../../server/utils/transcription'

const ORG = '11111111-1111-4111-8111-111111111111'
const FAKE_KEY = 'test-key-not-real-0000'

const req = (o: Partial<TranscribeRequest> = {}): TranscribeRequest => ({
  orgId: ORG, mime: 'audio/mp4', contentLength: 10, readBody: async () => new Uint8Array(10), ...o,
})
const deps = (o: Partial<TranscribeDeps> = {}): TranscribeDeps => ({
  authorize: async () => ({ userId: 'u1' }),
  takeSlot: async () => true,
  transcriber: async () => ({ text: ' torsion spring ' }),
  configured: () => true,
  ...o,
})
const status = async (p: Promise<unknown>) => (await p.then(() => null, (e: TranscribeError) => e))

describe('POST /api/transcribe handler', () => {
  it('401 when not signed in', async () => {
    const e = await status(handleTranscribe(req(), deps({ authorize: async () => { throw new TranscribeError(401, 'Sign in first') } })))
    expect(e?.statusCode).toBe(401)
  })
  it('403 with no org membership, and never reads the body or calls the provider', async () => {
    const readBody = vi.fn(); const transcriber = vi.fn()
    const e = await status(handleTranscribe(req({ readBody }), deps({ transcriber, authorize: async () => { throw new TranscribeError(403, 'You are not on this team') } })))
    expect(e?.statusCode).toBe(403)
    expect(readBody).not.toHaveBeenCalled()
    expect(transcriber).not.toHaveBeenCalled()
  })
  it('413 for an oversize declared length, without reading the body', async () => {
    const readBody = vi.fn()
    const e = await status(handleTranscribe(req({ contentLength: MAX_AUDIO_BYTES + 1, readBody }), deps()))
    expect(e?.statusCode).toBe(413)
    expect(readBody).not.toHaveBeenCalled()
  })
  it('413 for an oversize body with no declared length', async () => {
    const e = await status(handleTranscribe(req({ contentLength: 0, readBody: async () => new Uint8Array(MAX_AUDIO_BYTES + 1) }), deps()))
    expect(e?.statusCode).toBe(413)
  })
  it('415 for a bad mime', async () => {
    expect((await status(handleTranscribe(req({ mime: 'application/pdf' }), deps())))?.statusCode).toBe(415)
    expect((await status(handleTranscribe(req({ mime: undefined }), deps())))?.statusCode).toBe(415)
  })
  it('accepts every allowed format, including codec suffixes', async () => {
    for (const mime of ['audio/mp4', 'audio/x-m4a', 'audio/webm;codecs=opus', 'audio/ogg', 'audio/mpeg', 'audio/wav']) {
      await expect(handleTranscribe(req({ mime }), deps())).resolves.toEqual({ text: 'torsion spring' })
    }
    expect(audioExtension('audio/webm;codecs=opus')).toBe('webm')
    expect(audioExtension('audio/mp4')).toBe('m4a')
  })
  it('429 when rate limited, and the provider is not called', async () => {
    const transcriber = vi.fn()
    const e = await status(handleTranscribe(req(), deps({ takeSlot: async () => false, transcriber })))
    expect(e?.statusCode).toBe(429)
    expect(transcriber).not.toHaveBeenCalled()
  })
  it('503 "Dictation isn’t configured" when the key is missing', async () => {
    const e = await status(handleTranscribe(req(), deps({ configured: () => false })))
    expect(e?.statusCode).toBe(503)
    expect(e?.message).toBe('Dictation isn’t configured')
  })
  it('502 when the provider fails', async () => {
    const e = await status(handleTranscribe(req(), deps({ transcriber: async () => { throw new Error('boom') } })))
    expect(e?.statusCode).toBe(502)
  })
  it('returns empty text for no speech', async () => {
    await expect(handleTranscribe(req(), deps({ transcriber: async () => ({ text: '  ' }) }))).resolves.toEqual({ text: '' })
  })
  it('400 for a missing company or empty audio', async () => {
    expect((await status(handleTranscribe(req({ orgId: undefined }), deps())))?.statusCode).toBe(400)
    expect((await status(handleTranscribe(req({ readBody: async () => new Uint8Array(0) }), deps())))?.statusCode).toBe(400)
  })
  it('happy path: trims text, logs only status, time and size, never the key or transcript', async () => {
    const log = vi.fn()
    const out = await handleTranscribe(req(), deps({ log }))
    expect(out).toEqual({ text: 'torsion spring' })
    expect(JSON.stringify(out)).not.toContain(FAKE_KEY)
    expect(log.mock.calls[0]![0]).toMatch(/^\[transcribe\] ok \d+ms 10B$/)
    expect(log.mock.calls.flat().join(' ')).not.toContain('torsion')
  })
})

describe('OpenAI provider', () => {
  it('sends the key only to OpenAI, posts the file with its real type, and never returns the key', async () => {
    process.env.OPENAI_API_KEY = FAKE_KEY
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: ' hello ' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const out = await openAiTranscriber({ audio: new Uint8Array(5), mime: 'audio/mp4', prompt: 'hint' })
    expect(out).toEqual({ text: 'hello' })
    expect(JSON.stringify(out)).not.toContain(FAKE_KEY)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions')
    const form = init.body as FormData
    expect((form.get('file') as File).name).toBe('dictation.m4a')
    expect(form.get('model')).toBe('gpt-4o-transcribe')
    vi.unstubAllGlobals(); delete process.env.OPENAI_API_KEY
  })
  it('throws a safe 502 without leaking the key when OpenAI errors', async () => {
    process.env.OPENAI_API_KEY = FAKE_KEY
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`bad ${FAKE_KEY}`, { status: 401 })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const e = await status(openAiTranscriber({ audio: new Uint8Array(5), mime: 'audio/webm' }))
    expect(e?.statusCode).toBe(502)
    expect(e?.message).not.toContain(FAKE_KEY)
    vi.restoreAllMocks(); vi.unstubAllGlobals(); delete process.env.OPENAI_API_KEY
  })
})
