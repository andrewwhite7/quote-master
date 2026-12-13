<script setup lang="ts">
// Voice dictation for the few fields that still need words (field-first:
// tap, don't type). Speaks into the bound text, adding to what's there.
// Hidden where the browser has no speech recognition (never on the native app).
import { dictateProblem, nativeProblemNote, type MicPermission } from '~/utils/dictate'
import { createDictation, type RecognitionCtor } from '~/utils/dictateSession'
import { createNativeRecognition, isNativeDictation, nativeMicPermission } from '~/utils/nativeDictation'

const model = defineModel<string>({ default: '' })
const w = typeof window === 'undefined' ? undefined : window as unknown as { SpeechRecognition?: RecognitionCtor, webkitSpeechRecognition?: RecognitionCtor }
// Inside the Capacitor shell the Web Speech API is unreliable or missing in
// WKWebView, so use the native speech plugin there. Browsers keep Web Speech.
const native = isNativeDictation()
const Rec = native ? createNativeRecognition() : (w?.SpeechRecognition ?? w?.webkitSpeechRecognition)
const listening = ref(false)
const problem = ref('')
// SSR has no speech API and is not the native shell. The client render is.
// Gate the button so hydration does not mismatch, then show it after mount.
const show = ref(false)
// Set only inside the click handler, before start(). Errors that fire with
// no tap (or before the mic prompt is answered) stay off the screen.
let requested = false

async function permission(): Promise<MicPermission> {
  if (native) return nativeMicPermission()
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') return status.state
  } catch { /* Safari has no microphone permission query. */ }
  return 'unknown'
}

async function explain(error?: string, detail?: string, trace?: string) {
  if (native && detail) console.error('Native dictation failed:', detail)
  const next = dictateProblem(error, { requested, permission: await permission(), online: navigator.onLine })
  if (!requested) return
  problem.value = next ? `${next}${native ? nativeProblemNote(error, trace) : ''}` : ''
}

const session = Rec
  ? createDictation(Rec, {
      onText: (said) => { model.value = [model.value?.trim(), said].filter(Boolean).join(' ') },
      onListening: (on) => { listening.value = on },
      // First-time mic prompt still open: don't call it "not responding".
      permissionPending: async () => (await permission()) === 'prompt',
      onProblem: (kind, error, detail, trace) => {
        if (kind === 'error') void explain(error, detail, trace)
        else if (kind === 'start') problem.value = 'Dictation couldn’t start. Try again.'
        else if (kind === 'silent') problem.value = 'Dictation isn’t responding. Use the mic on your keyboard instead.'
        else problem.value = 'Dictation stopped after a minute. Tap the mic to keep going.'
      },
    })
  : undefined

function toggle() {
  if (!session) return
  if (listening.value) { session.stop(); return }
  problem.value = ''
  requested = true
  session.start()
}

// Backgrounding the app (or leaving the page) must never leave the mic open.
const hardStop = () => session?.abort()
const onVisibility = () => { if (document.visibilityState === 'hidden') hardStop() }
onMounted(() => {
  show.value = true
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', hardStop)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('pagehide', hardStop)
  hardStop()
})
</script>

<template>
  <span v-if="show && Rec" class="dictate">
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
