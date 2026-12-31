// Speech to text for Dictate. Body: raw audio (Content-Type is the recording's
// mime). Query: orgId. Returns { text } ("" when no speech was heard).
// Signed in and a member of the org; rate limited; audio and text never stored.
import { handleTranscribe } from '../utils/transcribe'
import { costPerMinute, costUsd } from '../utils/transcribeCost'
import { TranscribeError, openAiTranscriber, transcriptionEnabled } from '../utils/transcription'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { orgId } = getQuery(event)
  try {
    return await handleTranscribe(
      {
        orgId,
        mime: getHeader(event, 'content-type'),
        contentLength: Number(getHeader(event, 'content-length')) || 0,
        readBody: async () => {
          const raw = await readRawBody(event, false)
          return raw ? new Uint8Array(raw) : undefined
        },
      },
      {
        authorize: async (id) => {
          if (!isUuid(id)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
          const { user } = await caller(event, id)
          return { userId: user.id }
        },
        takeSlot: async (org, userId) => {
          const { data, error } = await adminClient().rpc('take_transcribe_slot', { p_org: org, p_user: userId, p_limit: 20, p_window_minutes: 10 })
          // Fail closed: if the limiter is down, don't hand out free provider calls.
          if (error) { console.error('[transcribe] limiter failed', error.code); return false }
          return data === true
        },
        recordUsage: async (org, seconds) => {
          const { error } = await adminClient().rpc('record_transcribe_usage', { p_org: org, p_seconds: seconds, p_cost_usd: costUsd(seconds, costPerMinute()) })
          if (error) console.error('[transcribe] usage failed', error.code)
        },
        transcriber: openAiTranscriber,
        configured: transcriptionEnabled,
        tradeForOrg: async (id) => {
          const { data } = await adminClient().from('organizations').select('trade').eq('id', id).maybeSingle()
          return data?.trade
        },
        log: (line) => console.info(line),
      },
    )
  } catch (e) {
    if (e instanceof TranscribeError) throw createError({ statusCode: e.statusCode, statusMessage: e.message })
    throw e
  }
})
