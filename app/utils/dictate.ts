export type MicPermission = 'granted' | 'denied' | 'prompt' | 'unknown'

/**
 * What to tell the tech after a dictation attempt.
 * Nothing until they tap Dictate. "Allow the microphone…" only after a
 * permission request was actually denied (or the browser can't say, and
 * speech recognition reported not-allowed). A missing mic is its own line.
 * `not-allowed` while the prompt is still unanswered is ignored: Chrome
 * reports that before anyone has allowed or blocked the mic.
 */
export function dictateProblem(
  error: string | undefined,
  o: { requested: boolean, permission: MicPermission, online: boolean },
): string {
  if (!o.requested || !error) return ''
  if (error === 'audio-capture') return 'No microphone is available.'
  if (error === 'not-allowed') {
    if (o.permission === 'prompt' || o.permission === 'granted') return ''
    return 'Allow the microphone to dictate.'
  }
  if (!o.online) return 'Dictation needs a connection.'
  return 'Didn’t catch that. Try again.'
}
