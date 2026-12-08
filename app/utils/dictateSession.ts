// One dictation session, kept apart from the Vue component so it can be
// tested without a browser. iOS WebKit can start a recognizer that never
// fires result, error or end, so every session has a watchdog (nothing back
// at all), a hard max length, and a hard stop that detaches handlers.

export const DICTATE_WATCHDOG_MS = 8000
export const DICTATE_MAX_MS = 60000

export interface DictateResult { isFinal?: boolean, 0?: { transcript: string } }
export interface DictateEvent { resultIndex?: number, results: ArrayLike<DictateResult> }
export interface Recognition {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  stop: () => void
  abort?: () => void
  onstart?: (() => void) | null
  onaudiostart?: (() => void) | null
  onspeechstart?: (() => void) | null
  onresult: ((e: DictateEvent) => void) | null
  onend: (() => void) | null
  onerror: ((e: { error?: string }) => void) | null
}
export type RecognitionCtor = new () => Recognition

/** "the spring is broken" -> "The spring is broken." */
export const sentence = (t: string) => {
  const s = t.trim()
  return s ? s[0]!.toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.') : ''
}

/** Text of final results not yet in `done` (marks them). Interim results are ignored. */
export function finalText(results: ArrayLike<DictateResult>, done: Set<number> = new Set()): string {
  const out: string[] = []
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (done.has(i) || r?.isFinal === false) continue
    done.add(i)
    if (r?.[0]?.transcript) out.push(r[0].transcript)
  }
  return out.join(' ')
}

export interface DictateHooks {
  onText: (text: string) => void
  /** Listening started (true) or ended for any reason (false). */
  onListening: (on: boolean) => void
  /** The session ended without working. `error` is the recognizer's code. */
  onProblem: (kind: 'start' | 'silent' | 'toolong' | 'error', error?: string) => void
}

export function createDictation(Rec: RecognitionCtor, hooks: DictateHooks, limits = { watchdog: DICTATE_WATCHDOG_MS, max: DICTATE_MAX_MS }) {
  let rec: Recognition | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let maxTimer: ReturnType<typeof setTimeout> | undefined
  let done = new Set<number>()
  let on = false

  const setListening = (v: boolean) => { if (on !== v) { on = v; hooks.onListening(v) } }

  const clearTimers = () => { clearTimeout(watchdog); clearTimeout(maxTimer); watchdog = maxTimer = undefined }

  /** Drop the recognizer: no more callbacks from it, mic released. */
  function release() {
    clearTimers()
    const r = rec
    rec = undefined
    if (!r) return
    r.onstart = r.onaudiostart = r.onspeechstart = r.onresult = r.onend = r.onerror = null
    try { (r.abort ?? r.stop).call(r) } catch { /* already stopped */ }
  }

  function finish() {
    release()
    setListening(false)
  }

  function start() {
    release()
    done = new Set()
    const r = new Rec()
    rec = r
    r.lang = 'en-US'
    r.interimResults = false
    r.continuous = false
    const alive = () => { clearTimeout(watchdog); watchdog = undefined }
    r.onstart = r.onaudiostart = r.onspeechstart = alive
    r.onresult = (e) => {
      alive()
      const said = sentence(finalText(e.results, done))
      if (said) hooks.onText(said)
    }
    r.onerror = (e) => {
      if (rec !== r) return
      finish()
      // 'aborted' is us (or the browser) stopping it; not worth a message.
      if (e.error !== 'aborted') hooks.onProblem('error', e.error)
    }
    r.onend = () => { if (rec === r) finish() }
    setListening(true)
    watchdog = setTimeout(() => { finish(); hooks.onProblem('silent') }, limits.watchdog)
    maxTimer = setTimeout(() => { hooks.onProblem('toolong'); stop() }, limits.max)
    try {
      r.start()
    } catch {
      finish()
      hooks.onProblem('start')
    }
  }

  /**
   * Stop (tap, or max length): the UI goes idle at once, but the recognizer
   * keeps its result handler so the last words still land. If iOS never
   * sends onend, drop it after a short grace.
   */
  function stop() {
    if (!rec) return
    const r = rec
    clearTimers()
    setListening(false)
    maxTimer = setTimeout(() => { if (rec === r) finish() }, 3000)
    try { r.stop() } catch { finish() }
  }

  return { start, stop, abort: () => { if (rec || on) finish() }, get active() { return !!rec } }
}
