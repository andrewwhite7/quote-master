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
  /** `report` forces the error through even after Stop (native: no words, so say why). */
  onerror: ((e: { error?: string, message?: string, trace?: string, report?: boolean }) => void) | null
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
  onProblem: (kind: 'start' | 'silent' | 'toolong' | 'error', error?: string, detail?: string, trace?: string) => void
  /**
   * Asked when the watchdog fires with nothing heard. True means the mic or
   * Speech Recognition permission prompt is probably still open, so the
   * watchdog re-arms instead of reporting. Optional (Safari can't tell us).
   */
  permissionPending?: () => boolean | Promise<boolean>
}

export function createDictation(Rec: RecognitionCtor, hooks: DictateHooks, limits = { watchdog: DICTATE_WATCHDOG_MS, max: DICTATE_MAX_MS }) {
  let rec: Recognition | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let maxTimer: ReturnType<typeof setTimeout> | undefined
  let done = new Set<number>()
  let on = false
  let stopping = false
  // Old recognizers still delivering their last words after a re-tap.
  const draining = new Set<{ r: Recognition, timer: ReturnType<typeof setTimeout> }>()

  const setListening = (v: boolean) => { if (on !== v) { on = v; hooks.onListening(v) } }

  const clearTimers = () => { clearTimeout(watchdog); clearTimeout(maxTimer); watchdog = maxTimer = undefined }

  /** Drop the recognizer: no more callbacks from it, mic released. */
  function release() {
    clearTimers()
    const r = rec
    rec = undefined
    stopping = false
    if (!r) return
    r.onstart = r.onaudiostart = r.onspeechstart = r.onresult = r.onend = r.onerror = null
    try { (r.abort ?? r.stop).call(r) } catch { /* already stopped */ }
  }

  function finish() {
    release()
    setListening(false)
  }

  function dropDrained(d: { r: Recognition, timer: ReturnType<typeof setTimeout> }) {
    clearTimeout(d.timer)
    draining.delete(d)
    const r = d.r
    r.onresult = r.onend = r.onerror = null
    try { (r.abort ?? r.stop).call(r) } catch { /* already stopped */ }
  }

  /** Re-tap during the stop grace: let the old recognizer finish delivering. */
  function drain() {
    const r = rec
    if (!r || !stopping) return
    const mine = done
    rec = undefined
    stopping = false
    clearTimers()
    r.onstart = r.onaudiostart = r.onspeechstart = null
    const d = { r, timer: setTimeout(() => dropDrained(d), 3000) }
    draining.add(d)
    r.onresult = (e) => {
      const said = sentence(finalText(e.results, mine))
      if (said) hooks.onText(said)
    }
    r.onend = () => dropDrained(d)
    r.onerror = () => dropDrained(d)
  }

  function start() {
    drain()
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
      const quiet = stopping
      finish()
      // After a deliberate Stop (or the max length) a trailing no-speech or
      // aborted is expected. 'aborted' is us or the browser; not worth a message.
      if ((!quiet || e.report) && e.error !== 'aborted') hooks.onProblem('error', e.error, e.message, e.trace)
    }
    r.onend = () => { if (rec === r) finish() }
    setListening(true)
    const arm = () => {
      watchdog = setTimeout(async () => {
        let pending = false
        try { pending = !!(await hooks.permissionPending?.()) } catch { /* treat as not pending */ }
        if (rec !== r || stopping) return
        if (pending) { arm(); return }
        finish()
        hooks.onProblem('silent')
      }, limits.watchdog)
    }
    arm()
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
    stopping = true
    setListening(false)
    maxTimer = setTimeout(() => { if (rec === r) finish() }, 3000)
    try { r.stop() } catch { finish() }
  }

  const abort = () => {
    for (const d of [...draining]) dropDrained(d)
    if (rec || on) finish()
  }

  return { start, stop, abort, get active() { return !!rec } }
}
