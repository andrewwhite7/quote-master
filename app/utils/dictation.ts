// Dictate: record audio on the phone (getUserMedia + MediaRecorder), upload it
// to /api/transcribe, and hand the text back. Replaces the on-device speech
// recognizer, which returned nothing in the iOS app (issues #281, #323).
//
// Everything the browser or network can do is injected so this is unit tested
// without a microphone. The stale guard: every recording gets a ticket, and a
// late answer for an older ticket (re-tap, discard, unmount) is dropped.

export const DICTATE_MAX_MS = 120_000
/** Under this many bytes there is no usable speech (an empty container). */
export const DICTATE_MIN_BYTES = 1500
export const DICTATE_MIN_MS = 500

export const MSG = {
  denied: 'Allow the microphone in Settings > SquatchFlow.',
  noMic: 'No microphone is available.',
  busy: 'The microphone is busy. Close other apps using it and try again.',
  micFailed: 'The microphone couldn’t start. Try again.',
  unsupported: 'Dictation isn’t supported on this device.',
  silent: 'Didn’t hear anything. Try again.',
  network: 'Couldn’t transcribe. Check your connection and try again.',
  tooLong: 'That recording was too long. Keep it under two minutes.',
  autoStopped: 'Stopped at two minutes.',
} as const

export type DictationState = 'idle' | 'recording' | 'transcribing'

/** Thrown by the upload function. `status` is the HTTP status, 0 for network. */
export class TranscribeFailure extends Error {
  constructor(message: string, public status = 0) { super(message) }
}

interface RecorderLike {
  state: string
  mimeType: string
  ondataavailable: ((e: { data: Blob }) => void) | null
  onstop: (() => void) | null
  onerror: (() => void) | null
  start(): void
  stop(): void
}
export interface RecorderCtor {
  new (stream: MediaStream, opts?: { mimeType?: string }): RecorderLike
  isTypeSupported?: (mime: string) => boolean
}

export interface DictationDeps {
  getUserMedia: () => Promise<MediaStream>
  Recorder: RecorderCtor | undefined
  transcribe: (audio: Blob) => Promise<string>
}
export interface DictationEvents {
  onState: (s: DictationState) => void
  onElapsed: (seconds: number) => void
  onText: (text: string) => void
  /** A visible message. Empty string clears it. */
  onMessage: (msg: string) => void
}

/** iOS WKWebView records audio/mp4, Chrome audio/webm;codecs=opus. */
export function pickMime(Recorder: RecorderCtor | undefined): string {
  const list = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
  return list.find((m) => Recorder?.isTypeSupported?.(m)) ?? ''
}

export const formatElapsed = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

function micMessage(e: unknown): string {
  const name = (e as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return MSG.denied
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return MSG.noMic
  if (name === 'NotReadableError' || name === 'AbortError') return MSG.busy
  return MSG.micFailed
}

export function failureMessage(e: unknown): string {
  const f = e as { status?: number, message?: string } | null
  if (f?.status === 413) return MSG.tooLong
  // Specific, safe messages from our server: not configured, rate limited, bad format.
  if (f?.status && [415, 429, 503].includes(f.status) && f.message) return f.message
  return MSG.network
}

export function createDictation(deps: DictationDeps, ev: DictationEvents) {
  let ticket = 0
  let state: DictationState = 'idle'
  let stream: MediaStream | undefined
  let rec: RecorderLike | undefined
  let tick: ReturnType<typeof setInterval> | undefined
  let cap: ReturnType<typeof setTimeout> | undefined
  let startedAt = 0
  let keep = true

  const set = (s: DictationState) => { state = s; ev.onState(s) }
  function release() {
    clearInterval(tick); clearTimeout(cap); tick = cap = undefined
    stream?.getTracks().forEach((t) => t.stop())
    stream = undefined
  }

  async function start() {
    if (state !== 'idle') return
    ev.onMessage('')
    if (!deps.Recorder || !navigator.mediaDevices?.getUserMedia) { ev.onMessage(MSG.unsupported); return }
    const mine = ++ticket
    set('recording') // shown at once so a double tap can't open two recordings
    let s: MediaStream
    try { s = await deps.getUserMedia() } catch (e) {
      if (mine !== ticket) return
      set('idle'); ev.onMessage(micMessage(e)); return
    }
    if (mine !== ticket) { s.getTracks().forEach((t) => t.stop()); return } // discarded while the prompt was open
    stream = s
    const chunks: Blob[] = []
    const mimeType = pickMime(deps.Recorder)
    try { rec = new deps.Recorder(s, mimeType ? { mimeType } : undefined) } catch {
      release(); set('idle'); ev.onMessage(MSG.micFailed); return
    }
    const r = rec
    keep = true
    r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
    r.onerror = () => { if (mine === ticket) { keep = false; release(); rec = undefined; set('idle'); ev.onMessage(MSG.micFailed) } }
    r.onstop = () => {
      const ms = Date.now() - startedAt
      release()
      rec = undefined
      if (mine !== ticket || !keep) return
      const type = r.mimeType || mimeType || 'audio/mp4'
      const blob = new Blob(chunks, { type })
      if (ms < DICTATE_MIN_MS || blob.size < DICTATE_MIN_BYTES) { set('idle'); ev.onMessage(MSG.silent); return }
      set('transcribing')
      deps.transcribe(blob).then((text) => {
        if (mine !== ticket) return // an older recording answering late
        set('idle')
        if (text.trim()) ev.onText(text.trim())
        else ev.onMessage(MSG.silent)
      }, (e) => {
        if (mine !== ticket) return
        set('idle'); ev.onMessage(failureMessage(e))
      })
    }
    startedAt = Date.now()
    r.start()
    ev.onElapsed(0)
    tick = setInterval(() => ev.onElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    cap = setTimeout(() => { if (mine === ticket && state === 'recording') { ev.onMessage(MSG.autoStopped); stop() } }, DICTATE_MAX_MS)
  }

  /** Stop recording and transcribe what was said. */
  function stop() {
    if (state !== 'recording') return
    clearInterval(tick); clearTimeout(cap)
    if (rec && rec.state !== 'inactive') rec.stop()
    else { release(); set('idle') }
  }

  /** Drop the recording (backgrounded, left the page, unmounted). Releases the mic. */
  function discard() {
    const wasBusy = state !== 'idle'
    ticket++ // any pending upload answer is now stale
    keep = false
    const r = rec
    rec = undefined
    if (r) { r.ondataavailable = null; r.onstop = null; try { if (r.state !== 'inactive') r.stop() } catch { /* already stopped */ } }
    release()
    if (wasBusy) set('idle')
  }

  return { start, stop, discard, get state() { return state } }
}
