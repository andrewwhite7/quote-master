<script setup lang="ts">
// Voice dictation for the few fields that still need words (field-first:
// tap, don't type). Speaks into the bound text, adding to what's there.
// Hidden where the browser has no speech recognition.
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

/** "the spring is broken" -> "The spring is broken." */
const sentence = (t: string) => {
  const s = t.trim()
  return s ? s[0]!.toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.') : ''
}

function toggle() {
  if (!Rec) return
  if (listening.value) { rec?.stop(); return }
  problem.value = ''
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
    problem.value = e.error === 'not-allowed' ? 'Allow the microphone to dictate.' : navigator.onLine ? 'Didn’t catch that. Try again.' : 'Dictation needs a connection.'
  }
  rec.onend = () => { listening.value = false }
  listening.value = true
  rec.start()
}
onBeforeUnmount(() => rec?.stop())
</script>

<template>
  <span v-if="Rec" class="dictate">
    <UButton
      size="sm" :color="listening ? 'error' : 'neutral'" :variant="listening ? 'soft' : 'outline'"
      :icon="listening ? 'i-lucide-square' : 'i-lucide-mic'" :aria-pressed="listening" @click="toggle"
    >{{ listening ? 'Stop' : 'Dictate' }}</UButton>
    <span v-if="problem" class="d-err" role="status">{{ problem }}</span>
  </span>
</template>

<style scoped>
.dictate { display: inline-flex; align-items: center; gap: 8px; }
.d-err { font-size: 13px; color: var(--color-error); font-weight: 600; }
</style>
