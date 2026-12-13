export type MicPermission = 'granted' | 'denied' | 'prompt' | 'unknown'

/**
 * What to tell the tech after a dictation attempt.
 * Nothing until they tap Dictate. "Allow the microphone…" only after a
 * permission request was actually denied (or the browser can't say, and
 * speech recognition reported not-allowed). A missing mic is its own line
 * (`audio-capture`). `not-allowed` while the prompt is still unanswered is
 * ignored: Chrome reports that before anyone has allowed or blocked the mic.
 * `not-allowed` after the mic is already allowed means this page can't
 * dictate (a policy, or a frame that isn't allowed to use the mic).
 */
export function dictateProblem(
  error: string | undefined,
  o: { requested: boolean, permission: MicPermission, online: boolean },
): string {
  if (!o.requested || !error) return ''
  if (error === 'audio-capture') return 'No microphone is available.'
  if (error === 'not-allowed') {
    if (o.permission === 'prompt') return ''
    if (o.permission === 'granted') return 'Dictation isn’t available here.'
    return 'Allow the microphone to dictate.'
  }
  // Native plugin failures. These must stay specific: the generic line below
  // hid "plugin not implemented", a denied mic, and an audio-engine failure
  // behind the same "Didn't catch that".
  if (error.startsWith('native:')) return nativeDictateProblem(error.slice('native:'.length))
  if (!o.online) return 'Dictation needs a connection.'
  return 'Didn’t catch that. Try again.'
}

const NATIVE_PROBLEM: Record<string, string> = {
  unavailable: 'Dictation isn’t available in this app.',
  'permission-denied': 'Allow the microphone and speech recognition in Settings > SquatchFlow.',
  'mic-denied': 'Allow the microphone in Settings > SquatchFlow.',
  'speech-denied': 'Allow speech recognition in Settings > SquatchFlow.',
  'permission-prompt': 'Allow the microphone and speech recognition to dictate.',
  'service-not-allowed': 'Speech recognition isn’t available right now.',
  'audio-engine': 'The microphone couldn’t start. Try again.',
  'audio-session': 'The microphone couldn’t start. Try again.',
  'no-audio': 'The microphone isn’t picking up sound. Close other apps using the mic (or screen recording) and try again.',
  'no-transcript': 'Didn’t catch that. Try again.',
}

function nativeDictateProblem(code: string): string {
  return NATIVE_PROBLEM[code] ?? 'Dictation couldn’t finish. Try again.'
}

/** Short code appended on the native shell so a phone failure is identifiable. */
export function nativeProblemNote(error?: string, trace?: string): string {
  if (!error?.startsWith('native:')) return ''
  return ` (native: ${[error.slice('native:'.length), trace].filter(Boolean).join(', ')})`
}
