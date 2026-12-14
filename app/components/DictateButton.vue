<script setup lang="ts">
// Voice dictation for the few fields that still need words (field-first:
// tap, don't type). Records audio, sends it to the server to transcribe, and
// adds the words to what's already in the field. Same flow in the iOS shell
// and in browsers (issue #323).
import { createDictation, formatElapsed, type DictationState, type RecorderCtor } from '~/utils/dictation'

const model = defineModel<string>({ default: '' })
const transcribe = useTranscribe()
const state = ref<DictationState>('idle')
const elapsed = ref(0)
const message = ref('')
// Gate on mount so SSR/hydration never disagrees about browser support.
const show = ref(false)
const supported = ref(true)

const session = createDictation(
  {
    getUserMedia: () => navigator.mediaDevices.getUserMedia({ audio: true }),
    Recorder: typeof MediaRecorder === 'undefined' ? undefined : MediaRecorder as unknown as RecorderCtor,
    transcribe,
  },
  {
    onState: (s) => { state.value = s },
    onElapsed: (s) => { elapsed.value = s },
    onText: (said) => { model.value = [model.value?.trim(), said].filter(Boolean).join(' ') },
    onMessage: (m) => { message.value = m },
  },
)

function toggle() {
  if (state.value === 'transcribing') return
  if (state.value === 'recording') { session.stop(); return }
  void session.start()
}

// Backgrounding the app (or leaving the page) must never leave the mic open.
const onVisibility = () => { if (document.visibilityState === 'hidden') session.discard() }
const onHide = () => session.discard()
onMounted(() => {
  supported.value = typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
  show.value = true
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', onHide)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('pagehide', onHide)
  session.discard()
})
</script>

<template>
  <span v-if="show && supported" class="dictate">
    <UTooltip :text="state === 'recording' ? 'Stop' : 'Dictate'" :delay-duration="300">
      <UButton
        type="button" size="lg" :color="state === 'recording' ? 'error' : 'neutral'" :variant="state === 'recording' ? 'soft' : 'outline'"
        :icon="state === 'recording' ? 'i-lucide-square' : 'i-lucide-mic'" :loading="state === 'transcribing'"
        :disabled="state === 'transcribing'" :aria-label="state === 'recording' ? 'Stop dictating' : 'Dictate'" :aria-pressed="state === 'recording'"
        class="dictate-btn" @click="toggle"
      />
    </UTooltip>
    <span v-if="state === 'recording'" class="d-rec" role="status">Recording {{ formatElapsed(elapsed) }}</span>
    <span v-else-if="state === 'transcribing'" class="d-rec" role="status">Transcribing...</span>
    <span v-else-if="message" class="d-err" role="status">{{ message }}</span>
  </span>
</template>

<style scoped>
.dictate { display: inline-flex; align-items: center; gap: 8px; }
.dictate-btn { min-width: 44px; min-height: 44px; justify-content: center; }
.d-err { font-size: 13px; color: var(--color-error); font-weight: 600; }
.d-rec { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
</style>
