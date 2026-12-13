// Native (Capacitor iOS/Android) dictation. Web Speech is unreliable or
// missing inside WKWebView, so on native we wrap the Capgo speech plugin in
// the same shape as a browser SpeechRecognition. That lets createDictation
// keep every guard (watchdog, quiet errors after Stop, re-tap grace, 1-minute
// cap, hard stop) unchanged.
//
// @capgo/capacitor-speech-recognition@9.0.0 on iOS (the build in TestFlight 10):
// `start({ partialResults: false })` stays pending until SFSpeechRecognizer
// emits a final result. `stop()` rejects that pending call
// ("Recognition stopped before final results were produced.") and clears it,
// so the final transcript has nowhere to go. With `partialResults: true`,
// `start()` resolves once the audio engine is up and every hypothesis,
// including the final one after `endAudio()`, arrives on the `partialResults`
// listener. `listeningState: stopped` follows. The plugin's own stop fallback
// is 2s; createDictation drops the recognizer 3s after Stop, so the grace
// below sits between them.
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import type {
  SpeechRecognitionAudioLevelEvent,
  SpeechRecognitionErrorEvent,
  SpeechRecognitionListeningEvent,
  SpeechRecognitionPartialResultEvent,
  SpeechRecognitionPlugin,
} from '@capgo/capacitor-speech-recognition'
import type { Recognition, RecognitionCtor } from '~/utils/dictateSession'
import type { MicPermission } from '~/utils/dictate'

export type NativeSpeech = Pick<
  SpeechRecognitionPlugin,
  'start' | 'stop' | 'checkPermissions' | 'requestPermissions' | 'available' | 'getLastPartialResult'
> & {
  addListener(eventName: 'partialResults', listener: (event: SpeechRecognitionPartialResultEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'listeningState', listener: (event: SpeechRecognitionListeningEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'error', listener: (event: SpeechRecognitionErrorEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'audioLevel', listener: (event: SpeechRecognitionAudioLevelEvent) => void): Promise<PluginListenerHandle>
}

/** Plugin stop fallback is 2s; createDictation aborts the recognizer 3s after Stop. */
export const NATIVE_STOP_GRACE_MS = 2200

let cached: Promise<NativeSpeech> | undefined
/** Lazy: the plugin is only loaded inside the native shell. */
function plugin(): Promise<NativeSpeech> {
  cached ??= import('@capgo/capacitor-speech-recognition').then(m => m.SpeechRecognition as unknown as NativeSpeech)
  return cached
}

/** Mic level (0..1) at or under this for the whole session counts as "no audio". */
export const NATIVE_SILENT_LEVEL = 0.02

/** Keep the trace short enough to screenshot. */
const MAX_TRACE_STATES = 8

/** A plugin code is safe to show; anything else (free text) is dropped. */
function safeCode(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 40) : ''
}

export function isNativeDictation(): boolean {
  try { return Capacitor.isNativePlatform() } catch { return false }
}

/** Mic + speech permission as the OS reports it. */
export async function nativeMicPermission(load: () => Promise<NativeSpeech> = plugin): Promise<MicPermission> {
  try {
    const s = (await (await load()).checkPermissions()).speechRecognition
    if (s === 'granted') return 'granted'
    if (s === 'denied') return 'denied'
    return 'prompt'
  } catch { return 'unknown' }
}

export function nativeErrorText(e: unknown): string {
  if (typeof e === 'string') return e
  if (e && typeof e === 'object') {
    const o = e as { message?: unknown, code?: unknown }
    const code = typeof o.code === 'string' ? o.code : ''
    const message = typeof o.message === 'string' ? o.message : ''
    return [code, message].filter(Boolean).join(': ') || String(e)
  }
  return String(e ?? '')
}

/**
 * Map a plugin failure to a code dictateProblem understands.
 * `native:` codes are native-only and must not collapse to "Didn't catch that".
 * A user Stop rejection is `aborted` (createDictation stays quiet).
 */
export function nativeErrorCode(e: unknown): string {
  const blob = nativeErrorText(e).toLowerCase()
  if (/stopped before final results|force stopped before final/.test(blob)) return 'aborted'
  if (/no.?speech|no match/.test(blob)) return 'no-speech'
  if (/not implemented|plugin is not implemented|unimplemented/.test(blob)) return 'native:unavailable'
  if (/audio[_ ]engine|unable to start audio/.test(blob)) return 'native:audio-engine'
  if (/audio[_ ]session|failed to configure audio/.test(blob)) return 'native:audio-session'
  if (/microphone/.test(blob) && /denied|permission|not.?authorized/.test(blob)) return 'native:mic-denied'
  if (/speech/.test(blob) && /denied|permission|not.?authorized|missing/.test(blob)) return 'native:speech-denied'
  if (/permission|denied|not.?authorized/.test(blob)) return 'native:permission-denied'
  if (/unavailable|not supported|service-not-allowed/.test(blob)) return 'native:service-not-allowed'
  if (/network|offline/.test(blob)) return 'network'
  if (/\babort|cancel/.test(blob)) return 'aborted'
  const code = e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string'
    ? (e as { code: string }).code
    : ''
  return code ? `native:${code}` : 'native:error'
}

/**
 * Best transcript so far. iOS sends the full hypothesis in `matches[0]`
 * (each event replaces the last). Android segmented sessions put earlier
 * text in `accumulated`. An empty flush keeps the previous words.
 */
export function transcriptFromPartial(
  event: Pick<SpeechRecognitionPartialResultEvent, 'matches' | 'accumulated' | 'accumulatedText'>,
  previous = '',
): string {
  const full = event.accumulatedText?.trim()
  if (full) return full
  const accumulated = event.accumulated?.trim() ?? ''
  const current = event.matches?.[0]?.trim() ?? ''
  if (!accumulated && !current) return previous
  if (accumulated && current) return `${accumulated} ${current}`
  return accumulated || current
}

export function createNativeRecognition(load: () => Promise<NativeSpeech> = plugin): RecognitionCtor {
  return class NativeRecognition implements Recognition {
    lang = 'en-US'
    interimResults = false
    continuous = false
    onstart: Recognition['onstart'] = null
    onaudiostart: Recognition['onaudiostart'] = null
    onspeechstart: Recognition['onspeechstart'] = null
    onresult: Recognition['onresult'] = null
    onend: Recognition['onend'] = null
    onerror: Recognition['onerror'] = null
    private dead = false
    private settled = false
    private started = false
    private stopRequested = false
    private finishing = false
    private engineStarted = false
    private released = false
    private last = ''
    // Diagnostics for one session. Codes and numbers only, never customer words.
    private startCalled = false
    private partials = 0
    private maxLevel = 0
    private states: string[] = []
    private lastError = ''
    private sessionId: number | undefined
    private grace: ReturnType<typeof setTimeout> | undefined
    private handles: PluginListenerHandle[] = []
    private speech?: NativeSpeech

    /** Compact, screenshot-friendly summary of what reached JS. */
    private trace(): string {
      const parts = [
        `audio ${this.maxLevel.toFixed(2)}`,
        `partials ${this.partials}`,
        `states ${this.states.join('>') || 'none'}`,
      ]
      if (this.lastError) parts.push(`err ${this.lastError}`)
      return parts.join(', ')
    }

    /** Events from an older session (re-tap during the Stop grace) are not ours. */
    private mine(event: object): boolean {
      if (!this.startCalled) return false
      const id = (event as { sessionId?: unknown }).sessionId
      if (typeof id !== 'number') return true
      this.sessionId ??= id
      return this.sessionId === id
    }

    private fail(error: string, message?: string) {
      if (this.settled || this.dead) return
      this.settled = true
      clearTimeout(this.grace)
      const trace = this.trace()
      console.error('Native dictation trace:', error, trace, { engine: this.engineStarted, message })
      this.onerror?.({ error, message, trace, report: true })
      void this.release()
    }

    /** Why a session that started produced no words. */
    private emptyCode(): string {
      if (this.lastError) {
        const code = nativeErrorCode({ code: this.lastError, message: this.lastError })
        if (code !== 'aborted' && code !== 'no-speech') return code
      }
      return this.maxLevel <= NATIVE_SILENT_LEVEL ? 'native:no-audio' : 'native:no-transcript'
    }

    /**
     * One final result, then end. An empty transcript after the engine was
     * asked to start is reported, never a silent end. Stopping before the
     * engine was asked to start is a cancel, and stays quiet.
     */
    private commit() {
      if (this.settled || this.dead) return
      const transcript = this.last.trim()
      if (!transcript && this.startCalled) {
        this.fail(this.emptyCode(), this.lastError || undefined)
        return
      }
      this.settled = true
      clearTimeout(this.grace)
      if (transcript) {
        this.onresult?.({
          resultIndex: 0,
          results: [Object.assign([{ transcript }], { isFinal: true })],
        })
      }
      this.onend?.()
      void this.release()
    }

    private markStarted() {
      if (this.started || this.dead || this.settled) return
      this.started = true
      this.onstart?.()
    }

    private armGrace() {
      if (this.grace) return
      this.grace = setTimeout(() => { void this.onGrace() }, NATIVE_STOP_GRACE_MS)
    }

    private async onGrace() {
      if (this.settled || this.dead) return
      const p = this.speech
      if (!this.last.trim() && p) {
        try {
          const cached = await p.getLastPartialResult()
          const text = (cached?.text || cached?.matches?.[0] || '').trim()
          if (!this.settled && !this.dead && text) this.last = text
        } catch { /* cache already cleared, or the call failed */ }
      }
      this.commit()
    }

    private finishStop() {
      if (this.finishing || this.settled || this.dead) return
      this.finishing = true
      this.armGrace()
      void this.speech?.stop().catch(() => { /* grace or the stopped event commits */ })
    }

    private onPartial(event: SpeechRecognitionPartialResultEvent) {
      if (this.settled || this.dead || !this.mine(event)) return
      this.partials++
      this.last = transcriptFromPartial(event, this.last)
    }

    private onLevel(event: SpeechRecognitionAudioLevelEvent) {
      if (this.settled || this.dead || !this.startCalled) return
      if (typeof event.level === 'number' && event.level > this.maxLevel) this.maxLevel = event.level
    }

    private onListening(event: SpeechRecognitionListeningEvent) {
      if (this.settled || this.dead || !this.mine(event)) return
      const state = event.state ?? event.status
      if (state && this.states[this.states.length - 1] !== state && this.states.length < MAX_TRACE_STATES) this.states.push(state)
      if (event.errorCode) this.lastError = safeCode(event.errorCode)
      if (event.state === 'started' || event.status === 'started') this.markStarted()
      // `stoppingListening` is not the end: the final hypothesis arrives after it.
      if (event.state === 'stopped' || event.status === 'stopped') {
        // After Stop the error is kept for commit(), which reports it if no words came.
        if (!this.stopRequested && event.errorCode) {
          this.fail(nativeErrorCode({ code: event.errorCode, message: event.errorCode }), event.errorCode)
          return
        }
        this.commit()
      }
    }

    private onPluginError(event: SpeechRecognitionErrorEvent) {
      if (this.settled || this.dead || !this.mine(event)) return
      this.lastError = safeCode(event.code) || safeCode(event.message) || 'error'
      // After Stop, keep the error: words that arrived still win, otherwise
      // commit() reports it instead of ending quietly.
      if (this.stopRequested) return
      const message = event.message || event.code || 'Speech recognition error'
      this.fail(nativeErrorCode(event), message)
    }

    /** Drop a listener that arrived after abort already tore the session down. */
    private async track(handle: PluginListenerHandle) {
      if (this.released || this.dead) {
        await Promise.resolve(handle.remove()).catch(() => {})
        return
      }
      this.handles.push(handle)
    }

    private async listen(p: NativeSpeech) {
      await this.track(await p.addListener('partialResults', e => this.onPartial(e)))
      if (this.dead || this.released) return
      await this.track(await p.addListener('listeningState', e => this.onListening(e)))
      if (this.dead || this.released) return
      await this.track(await p.addListener('error', e => this.onPluginError(e)))
      if (this.dead || this.released) return
      try {
        await this.track(await p.addListener('audioLevel', e => this.onLevel(e)))
      } catch { /* diagnostics only: never block dictation on the meter */ }
    }

    private async release() {
      if (this.released) return
      this.released = true
      clearTimeout(this.grace)
      const handles = this.handles.splice(0)
      await Promise.all(handles.map(h => Promise.resolve(h.remove()).catch(() => {})))
    }

    private async ensureGranted(p: NativeSpeech): Promise<boolean> {
      let state = (await p.checkPermissions()).speechRecognition
      if (this.dead || this.settled || this.stopRequested) return false
      // `denied` will not show another iOS prompt. `prompt` still can.
      if (state !== 'granted' && state !== 'denied') state = (await p.requestPermissions()).speechRecognition
      if (this.dead || this.settled || this.stopRequested) return false
      if (state === 'granted') return true
      const unresolved = state === 'prompt' || state === 'prompt-with-rationale'
      const code = unresolved ? 'native:permission-prompt' : 'native:permission-denied'
      this.fail(code, `speechRecognition permission: ${state}`)
      return false
    }

    start() {
      void this.run()
    }

    private async run() {
      try {
        const p = this.speech = await load()
        if (this.dead || this.settled) return
        if (this.stopRequested) return this.commit()
        if (!(await this.ensureGranted(p))) {
          if (!this.settled && !this.dead) this.commit()
          return
        }
        if (!(await p.available()).available) {
          this.fail('native:service-not-allowed', 'Speech recognition is not available on this device')
          return
        }
        if (this.dead || this.settled) return
        if (this.stopRequested) return this.commit()
        await this.listen(p)
        if (this.dead || this.settled) return
        if (this.stopRequested) return this.commit()
        this.engineStarted = true
        // Stop landed before the engine was asked to start: nothing was heard.
        if (this.stopRequested) return this.commit()
        this.startCalled = true
        try {
          // partialResults makes start() resolve immediately. The transcript
          // arrives on the listener, including the final one after stop().
          await p.start({
            language: this.lang || 'en-US',
            partialResults: true,
            popup: false,
            addPunctuation: true,
          })
        } catch (e) {
          if (this.settled || this.dead) return
          // Stop rejected the pending start(): finish now, not after the grace.
          if (this.stopRequested) { this.commit(); return }
          this.fail(nativeErrorCode(e), nativeErrorText(e))
          return
        }
        if (this.settled || this.dead) return
        this.markStarted()
        if (this.stopRequested) this.finishStop()
      } catch (e) {
        if (this.settled || this.dead) return
        if (this.stopRequested) {
          this.commit()
          return
        }
        this.fail(nativeErrorCode(e), nativeErrorText(e))
      }
    }

    /** Stop listening. The last partial (or the cache) is committed, not discarded. */
    stop() {
      if (this.settled || this.dead) return
      this.stopRequested = true
      if (this.engineStarted) this.finishStop()
    }

    /** Hard stop: drop callbacks and release the mic. In-flight words are discarded. */
    abort() {
      this.dead = true
      this.settled = true
      this.onstart = this.onaudiostart = this.onspeechstart = null
      this.onresult = this.onend = this.onerror = null
      clearTimeout(this.grace)
      if (!this.finishing) {
        this.finishing = true
        void this.speech?.stop().catch(() => {})
      }
      void this.release()
    }
  }
}
