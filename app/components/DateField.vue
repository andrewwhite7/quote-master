<script setup lang="ts">
// A date field that takes typed dates AND opens the native picker.
// Typing MM/DD/YYYY or YYYY-MM-DD is accepted; the stored value is
// always YYYY-MM-DD. A finger tap on the field (iPhone/iPad) or the calendar
// button opens the native picker. A mouse or trackpad click just puts the
// cursor in the field: an open desktop calendar takes every keystroke, so
// opening it there made typed dates silently disappear.
//
// commit() is the save-time contract: it reads what is on screen (and in the
// picker) directly, so the date is never lost to a missed input/change event.
const model = defineModel<string>({ default: '' })
const props = withDefaults(defineProps<{ id?: string, placeholder?: string }>(), {
  id: 'date',
  placeholder: 'MM/DD/YYYY or YYYY-MM-DD',
})
const emit = defineEmits<{ invalid: [boolean] }>()

const text = ref(model.value)
const dateInput = ref<HTMLInputElement>()
const nativePicker = ref<HTMLInputElement>()
const error = ref('')

// Outside changes show up here; what you're typing stays as typed until you leave the field.
watch(model, (v) => { if (v !== text.value && v !== parseDate(text.value)) text.value = v })

function parseDate(value: string): string | null {
  const s = value.trim()
  if (!s) return ''
  const pad = (n: string | number) => String(n).padStart(2, '0')
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  let y: string, mo: string, d: string
  if (m) { y = m[1]!; mo = m[2]!; d = m[3]! }
  else {
    m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
    if (!m) return null
    mo = m[1]!; d = m[2]!; y = m[3]!
  }
  const iso = `${y}-${pad(mo)}-${pad(d)}`
  const dt = new Date(`${iso}T12:00:00`)
  return !Number.isNaN(dt.getTime()) && dt.getFullYear() === Number(y) && dt.getMonth() === Number(mo) - 1 && dt.getDate() === Number(d) ? iso : null
}
function onInput() {
  const iso = parseDate(text.value)
  const bad = text.value.trim() !== '' && iso === null
  error.value = ''
  emit('invalid', bad)
  if (!bad) model.value = iso ?? ''
}
function normalize(): boolean {
  // Read the DOM, not just the ref: v-model can lag (keyboard composition,
  // autofill) and a picker can set its value without firing an event.
  if (dateInput.value && dateInput.value.value !== text.value) text.value = dateInput.value.value
  if (!text.value.trim()) syncFromPicker()
  const iso = parseDate(text.value)
  if (iso === null) { error.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; emit('invalid', true); return false }
  error.value = ''
  emit('invalid', false)
  model.value = iso
  text.value = iso
  return true
}
function openPicker() {
  const el = nativePicker.value
  if (!el) return
  try {
    if (typeof el.showPicker === 'function') el.showPicker()
    else { el.focus(); el.click() }
  } catch {
    el.focus()
  }
}
function onPointerDown(e: PointerEvent) {
  if (e.pointerType === 'mouse') return
  if (document.activeElement !== dateInput.value) openPicker()
}
/** Take the picker's value if it has one the field doesn't show yet. */
function syncFromPicker() {
  const v = nativePicker.value?.value
  if (!v || v === model.value && v === text.value) return
  model.value = v
  text.value = v
  error.value = ''
  emit('invalid', false)
}
defineExpose({ commit: normalize })
</script>

<template>
  <span class="date-field">
    <input
      :id="id" ref="dateInput" v-model="text" class="input" type="text" inputmode="numeric"
      :placeholder="placeholder" autocomplete="off"
      @input="onInput" @blur="normalize" @keydown.enter.prevent="normalize" @pointerdown="onPointerDown"
    >
    <button type="button" class="date-picker-btn" aria-label="Open calendar" @click="openPicker">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    <input ref="nativePicker" class="native-picker" type="date" tabindex="-1" aria-hidden="true" :value="model" @input="syncFromPicker" @change="syncFromPicker" @blur="syncFromPicker">
    <span v-if="error" class="date-err" role="alert">{{ error }}</span>
  </span>
</template>

<style scoped>
.date-field { position: relative; display: block; }
.date-field .input { padding-right: 52px; }
.date-picker-btn { position: absolute; right: 2px; top: 2px; width: 44px; height: 44px; display: grid; place-items: center; border: 0; border-radius: var(--radius-md); background: transparent; color: var(--color-secondary); }
.date-picker-btn:active { background: var(--color-secondary-container); }
.native-picker { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.date-err { display: block; color: var(--color-error); font-size: var(--text-sm); font-weight: 600; margin: 4px 2px 0; }
</style>