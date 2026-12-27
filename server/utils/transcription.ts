import process from 'node:process'

// Speech to text for the Dictate button. The tech records audio on the phone,
// uploads it to /api/transcribe, and gets text back. The provider sits behind
// a small interface so it can be swapped. The key (OPENAI_API_KEY) is server
// only: never sent to a browser, never logged.

export interface TranscribeInput { audio: Uint8Array, mime: string, prompt?: string }
export interface TranscribeResult { text: string, seconds?: number }
export type Transcriber = (input: TranscribeInput) => Promise<TranscribeResult>

/** Raised for a failure with a status and a message that is safe to show. */
export class TranscribeError extends Error {
  constructor(public statusCode: number, message: string) { super(message) }
}

/** About two minutes of compressed audio. */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024
export const RATE_LIMIT = 20
export const RATE_WINDOW_MINUTES = 10

/** Hints the model toward the words this trade uses. */
export const DICTATION_PROMPT = 'Garage door service notes. Terms: torsion spring, extension spring, opener, LiftMaster, Chamberlain, Genie, '
  + '16x7, 9x7, 16x8, 8x7, R-value, insulated, weather seal, cable drum, bottom bracket, track, rollers, hinges, panel, safety sensors, '
  + 'photo eyes, trolley, header, jamb, struts, Wayne Dalton, Clopay, Amarr.'

const EXT: Record<string, string> = {
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'm4a', 'video/mp4': 'm4a',
  'audio/webm': 'webm', 'video/webm': 'webm',
  'audio/ogg': 'ogg', 'application/ogg': 'ogg',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
}

/** Bare mime ("audio/webm" from "audio/webm;codecs=opus"), lowercased. */
export const baseMime = (mime: string | undefined) => (mime ?? '').split(';')[0]!.trim().toLowerCase()
export const allowedMime = (mime: string | undefined) => baseMime(mime) in EXT
export const audioExtension = (mime: string) => EXT[baseMime(mime)] ?? 'webm'

export const transcriptionModel = () => process.env.TRANSCRIBE_MODEL?.trim() || 'gpt-4o-transcribe'
export const transcriptionEnabled = () => !!process.env.OPENAI_API_KEY?.trim()

/** Default provider: OpenAI audio transcriptions. */
export const openAiTranscriber: Transcriber = async ({ audio, mime, prompt }) => {
  const key = process.env.OPENAI_API_KEY?.trim()
  if (!key) throw new TranscribeError(503, 'Dictation isn’t configured')
  const form = new FormData()
  form.append('file', new Blob([audio as BlobPart], { type: baseMime(mime) }), `dictation.${audioExtension(mime)}`)
  form.append('model', transcriptionModel())
  form.append('response_format', 'json')
  if (prompt) form.append('prompt', prompt)
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(45_000),
  }).catch(() => null)
  if (!res?.ok) {
    // Status only. The body can echo request details, so it is not logged.
    console.error('[transcribe] provider failed', res?.status ?? 'network')
    throw new TranscribeError(502, 'Couldn’t transcribe. Check your connection and try again.')
  }
  const data = await res.json().catch(() => ({})) as { text?: unknown, usage?: { seconds?: unknown } }
  const seconds = typeof data.usage?.seconds === 'number' ? data.usage.seconds : undefined
  return { text: typeof data.text === 'string' ? data.text.trim() : '', seconds }
}
