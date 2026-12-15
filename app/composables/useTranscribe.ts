import { TranscribeFailure } from '~/utils/dictation'

// Uploads one recording to /api/transcribe and returns the text.
// The recording's real mime type goes in Content-Type; the server checks it.
export function useTranscribe() {
  const supabase = useSupabaseClient()
  const { session } = useSession()
  return async function transcribe(audio: Blob): Promise<string> {
    const orgId = session.member?.orgId
    const { data: { session: auth } } = await supabase.auth.getSession()
    if (!orgId || !auth) throw new TranscribeFailure('Sign in to dictate.', 401)
    try {
      const res = await $fetch<{ text?: string }>(`/api/transcribe?orgId=${encodeURIComponent(orgId)}`, {
        method: 'POST',
        body: audio,
        headers: { Authorization: `Bearer ${auth.access_token}`, 'Content-Type': audio.type || 'audio/mp4' },
      })
      return res.text ?? ''
    } catch (e) {
      const err = e as { statusCode?: number, status?: number, data?: { statusMessage?: string } }
      const status = err.statusCode ?? err.status ?? 0
      throw new TranscribeFailure(err.data?.statusMessage || '', status)
    }
  }
}
