import { billableSeconds } from './transcribeCost'
import { DICTATION_PROMPT, MAX_AUDIO_BYTES, RATE_LIMIT, RATE_WINDOW_MINUTES, TranscribeError, allowedMime, baseMime, dictationPrompt, type Transcriber } from './transcription'

// Request handling for POST /api/transcribe, free of Nitro so it can be tested
// with fakes. The route file supplies the real sign-in check, rate limiter and
// provider.

export interface TranscribeDeps {
  /** Resolves the signed-in caller in the org (throws 401/403 like caller()). */
  authorize: (orgId: string) => Promise<{ userId: string }>
  /** True when the caller still has quota; records the use. */
  takeSlot: (orgId: string, userId: string) => Promise<boolean>
  transcriber: Transcriber
  configured: () => boolean
  /** Adds one use to the company's monthly cost. Must never throw into the request. */
  recordUsage?: (orgId: string, seconds: number) => Promise<void>
  log?: (line: string) => void
  /** Company trade. Missing keeps the garage-door prompt. */
  tradeForOrg?: (orgId: string) => Promise<unknown>
}

export interface TranscribeRequest { orgId: unknown, mime: string | undefined, contentLength?: number, readBody: () => Promise<Uint8Array | undefined> }

/** Returns { text }. Empty text means no speech was heard. */
export async function handleTranscribe(req: TranscribeRequest, deps: TranscribeDeps): Promise<{ text: string }> {
  const started = Date.now()
  if (typeof req.orgId !== 'string' || !/^[0-9a-f-]{36}$/i.test(req.orgId)) throw new TranscribeError(400, 'Missing company')
  const { userId } = await deps.authorize(req.orgId) // 401 / 403
  if (!deps.configured()) throw new TranscribeError(503, 'Dictation isn’t configured')
  if (!allowedMime(req.mime)) throw new TranscribeError(415, 'That audio format isn’t supported.')
  const tooLong = () => new TranscribeError(413, 'That recording is too long. Keep it under two minutes.')
  if ((req.contentLength ?? 0) > MAX_AUDIO_BYTES) throw tooLong() // declared size: rejected before reading the body
  const body = await req.readBody()
  if ((body?.byteLength ?? 0) > MAX_AUDIO_BYTES) throw tooLong()
  if (!body || body.byteLength === 0) throw new TranscribeError(400, 'No audio received.')
  if (!(await deps.takeSlot(req.orgId, userId))) {
    throw new TranscribeError(429, `Too many recordings. Wait a few minutes (limit ${RATE_LIMIT} per ${RATE_WINDOW_MINUTES} minutes).`)
  }
  const size = body.byteLength
  try {
    const trade = deps.tradeForOrg ? await deps.tradeForOrg(req.orgId as string).catch(() => 'garage_doors') : 'garage_doors'
    const { text, seconds } = await deps.transcriber({ audio: body, mime: baseMime(req.mime), prompt: dictationPrompt(trade) || DICTATION_PROMPT })
    // Usage is recorded after a successful provider call. Overage is still served (billed monthly), never blocked.
    await deps.recordUsage?.(req.orgId, billableSeconds(seconds, size)).catch(() => console.error('[transcribe] usage record failed'))
    // Status, duration and size only. Never the audio or the transcript.
    deps.log?.(`[transcribe] ok ${Date.now() - started}ms ${size}B`)
    return { text: text.trim() }
  } catch (e) {
    deps.log?.(`[transcribe] failed ${Date.now() - started}ms ${size}B`)
    if (e instanceof TranscribeError) throw e
    throw new TranscribeError(502, 'Couldn’t transcribe. Check your connection and try again.')
  }
}
