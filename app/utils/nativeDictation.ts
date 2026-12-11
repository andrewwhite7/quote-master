// Native (Capacitor iOS/Android) dictation. Web Speech is unreliable or
// missing inside WKWebView, so on native we wrap the Capgo speech plugin in
// the same shape as a browser SpeechRecognition. That lets createDictation
// keep every guard (watchdog, quiet errors after Stop, re-tap grace, 1-minute
// cap, hard stop) unchanged.
import { Capacitor } from '@capacitor/core'
import type { SpeechRecognitionPlugin } from '@capgo/capacitor-speech-recognition'
import type { Recognition, RecognitionCtor } from '~/utils/dictateSession'
import type { MicPermission } from '~/utils/dictate'

export type NativeSpeech = Pick<SpeechRecognitionPlugin, 'start' | 'stop' | 'checkPermissions' | 'requestPermissions' | 'available'>

let cached: Promise<NativeSpeech> | undefined
/** Lazy: the plugin is only loaded inside the native shell. */
function plugin(): Promise<NativeSpeech> {
  cached ??= import('@capgo/capacitor-speech-recognition').then(m => m.SpeechRecognition)
  return cached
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

/** Map a plugin failure to the Web Speech error codes dictateProblem understands. */
export function nativeErrorCode(e: unknown): string {
  const msg = String((e as { message?: string })?.message ?? e).toLowerCase()
  if (/no.?speech|no match/.test(msg)) return 'no-speech'
  if (/permission|denied|not.?authorized/.test(msg)) return 'not-allowed'
  if (/network|offline/.test(msg)) return 'network'
  if (/abort|cancel/.test(msg)) return 'aborted'
  return 'error'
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
    private speech?: NativeSpeech

    private fail(error: string) {
      if (this.dead) return
      this.dead = true
      this.onerror?.({ error })
    }

    start() {
      void this.run()
    }

    private async run() {
      try {
        const p = this.speech = await load()
        // Native prompts for mic + speech here; denial maps to "mic blocked".
        let state = (await p.checkPermissions()).speechRecognition
        if (state !== 'granted') state = (await p.requestPermissions()).speechRecognition
        if (this.dead) return
        if (state !== 'granted') return this.fail('not-allowed')
        if (!(await p.available()).available) return this.fail('service-not-allowed')
        if (this.dead) return
        this.onstart?.()
        // Without partialResults, start() settles when the utterance ends.
        const { matches } = await p.start({ language: this.lang, partialResults: false, popup: false })
        if (this.dead) return
        this.dead = true
        const transcript = matches?.[0]?.trim()
        if (transcript) this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal: true })] })
        this.onend?.()
      } catch (e) {
        this.fail(nativeErrorCode(e))
      }
    }

    /** Stop listening; the pending start() still delivers the last words. */
    stop() {
      void this.speech?.stop().catch(() => {})
    }

    /** Hard stop: drop callbacks and release the mic. */
    abort() {
      this.dead = true
      this.onresult = this.onend = this.onerror = null
      void this.speech?.stop().catch(() => {})
    }
  }
}
