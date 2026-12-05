<script setup lang="ts">
// Voice dictation for the few fields that still need words (field-first:
// tap, don't type). Speaks into the bound text, adding to what's there.
// Hidden where the browser has no speech recognition.
import { dictateProblem, type MicPermission } from '~/utils/dictate'

interface Recognition {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  stop: () => void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: ((e: { error?: string }) => void) | null
}
type RecognitionCtor = new () => Recognition

const model = defineModel<string>({ default: '' })
const w = typeof window === 'undefined' ? undefined : window as unknown as { SpeechRecognition?: RecognitionCtor, webkitSpeechRecognition?: RecognitionCtor }
const Rec = w?.SpeechRecognition ?? w?.webkitSpeechRecognition
const listening = ref(false)
const problem = ref('')
let rec: Recognition | undefined
// Set only inside the click handler, before start(). Errors that fire with
// no tap (or before the mic prompt is answered) stay off the screen.
let requested = false

/** "the spring is broken" -> "The spring is broken." */
const sentence = (t: string) => {
  const s = t.trim()
  return s ? s[0]!.toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.') : ''
}

async function permission(): Promise<MicPermission> {
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') return status.state
  } catch { /* Safari has no microphone permission query. */ }
  return 'unknown'
}

async function explain(error?: string) {
  const next = dictateProblem(error, { requested, permission: await permission(), online: navigator.onLine })
  if (requested) problem.value = next
}

function toggle() {
  if (!Rec) return
  if (listening.value) { rec?.stop(); return }
  problem.value = ''
  requested = true
  rec = new Rec()
  rec.lang = 'en-US'
  rec.interimResults = false
  rec.continuous = false
  rec.onresult = (e) => {
    const said = sentence(Array.from(e.results).map((r) => r[0]?.transcript ?? '').join(' '))
    if (said) model.value = [model.value?.trim(), said].filter(Boolean).join(' ')
  }
  rec.onerror = (e) => {
    listening.value = false
    void explain(e.error)
  }
  rec.onend = () => { listening.value = false }
  listening.value = true
  try {
    rec.start()
  } catch {
    // start() throws InvalidStateError when recognition is already running,
    // not because the device has no mic. A missing mic arrives as audio-capture.
    listening.value = false
    problem.value = 'Dictation couldn’t start. Try again.'
  }
}
onBeforeUnmount(() => rec?.stop())
</script>

<template>
  <span v-if="Rec" class="dictate">
    <UTooltip :text="listening ? 'Stop' : 'Dictate'" :delay-duration="300">
      <UButton
        type="button" size="lg" :color="listening ? 'error' : 'neutral'" :variant="listening ? 'soft' : 'outline'"
        :icon="listening ? 'i-lucide-square' : 'i-lucide-mic'" :aria-label="listening ? 'Stop dictating' : 'Dictate'" :aria-pressed="listening"
        class="dictate-btn" @click="toggle"
      />
    </UTooltip>
    <span v-if="problem" class="d-err" role="status">{{ problem }}</span>
  </span>
</template>

<style scoped>
.dictate { display: inline-flex; align-items: center; gap: 8px; }
.dictate-btn { min-width: 44px; min-height: 44px; justify-content: center; }
.d-err { font-size: 13px; color: var(--color-error); font-weight: 600; }
</style>
