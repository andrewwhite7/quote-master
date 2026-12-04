<script setup lang="ts">
// A date field that takes typed dates AND has a calendar.
// Typing MM/DD/YYYY or YYYY-MM-DD is accepted; the stored value is
// always YYYY-MM-DD.
//
// Two calendars:
// - A finger (iPhone/iPad) tap on the field or the calendar button opens the
//   phone's native picker, which works well for touch.
// - A mouse click or keyboard press on the calendar button opens our own
//   in-page calendar. Desktop Chrome's native popup, opened on a hidden input,
//   closed on a mouse click without setting the date; the in-page one is plain
//   buttons, so a click always lands.
// A mouse click in the text field just puts the cursor there: an open desktop
// calendar takes every keystroke, so opening it there made typed dates vanish.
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
const root = ref<HTMLElement>()
const dateInput = ref<HTMLInputElement>()
const nativePicker = ref<HTMLInputElement>()
const calBtn = ref<HTMLButtonElement>()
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
function setDate(iso: string) {
  model.value = iso
  text.value = iso
  error.value = ''
  emit('invalid', false)
}
function openNativePicker() {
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
  if (document.activeElement !== dateInput.value) openNativePicker()
}
/** Take the picker's value if it has one the field doesn't show yet. */
function syncFromPicker() {
  const v = nativePicker.value?.value
  if (!v || v === model.value && v === text.value) return
  setDate(v)
}

// ---- calendar button: native picker for touch, in-page calendar otherwise
let btnPointer = ''
function onBtnPointerDown(e: PointerEvent) { btnPointer = e.pointerType }
function onBtnClick() {
  const touch = btnPointer === 'touch' || btnPointer === 'pen'
  btnPointer = ''
  if (touch) openNativePicker()
  else if (calOpen.value) closeCal(true)
  else openCal()
}

// ---- in-page calendar
const pad2 = (n: number) => String(n).padStart(2, '0')
const isoOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const dateOf = (iso: string) => new Date(`${iso}T12:00:00`)
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const calOpen = ref(false)
const focusDay = ref('') // the day that holds keyboard focus in the grid
const view = computed(() => { const d = dateOf(focusDay.value || isoOf(new Date())); return { y: d.getFullYear(), m: d.getMonth() } })
const monthTitle = computed(() => new Date(view.value.y, view.value.m, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }))
const todayIso = ref('')
const cells = computed(() => {
  const first = new Date(view.value.y, view.value.m, 1, 12)
  const start = new Date(first)
  start.setDate(1 - first.getDay())
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    return {
      iso: isoOf(d),
      day: d.getDate(),
      inMonth: d.getMonth() === view.value.m,
      sunday: d.getDay() === 0,
      label: d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    }
  })
})

function focusGrid() {
  nextTick(() => root.value?.querySelector<HTMLButtonElement>(`.cal-day[data-date="${focusDay.value}"]`)?.focus())
}
function openCal() {
  todayIso.value = isoOf(new Date())
  focusDay.value = model.value || parseDate(text.value) || todayIso.value
  calOpen.value = true
  focusGrid()
}
function closeCal(refocus = false) {
  calOpen.value = false
  if (refocus) calBtn.value?.focus()
}
function pick(iso: string) {
  setDate(iso)
  closeCal(true)
}
function moveDays(n: number) {
  const d = dateOf(focusDay.value)
  d.setDate(d.getDate() + n)
  focusDay.value = isoOf(d)
  focusGrid()
}
function moveMonths(n: number, focus = true) {
  const d = dateOf(focusDay.value)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, last))
  focusDay.value = isoOf(d)
  if (focus) focusGrid()
}
function onGridKey(e: KeyboardEvent) {
  const step: Record<string, () => void> = {
    ArrowLeft: () => moveDays(-1),
    ArrowRight: () => moveDays(1),
    ArrowUp: () => moveDays(-7),
    ArrowDown: () => moveDays(7),
    PageUp: () => moveMonths(-1),
    PageDown: () => moveMonths(1),
  }
  const fn = step[e.key]
  if (fn) { e.preventDefault(); fn() }
}
function onCalKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCal(true) }
}
// Close when focus or a press goes somewhere else on the page. A press inside
// the field (days, month arrows) never closes it, so a day click always lands.
function onDocPointerDown(e: PointerEvent) {
  if (calOpen.value && root.value && !root.value.contains(e.target as Node)) closeCal()
}
function onFocusOut(e: FocusEvent) {
  const to = e.relatedTarget as Node | null
  // No relatedTarget = focus went nowhere (Safari doesn't focus clicked buttons): keep it open.
  if (to && root.value && !root.value.contains(to)) closeCal()
}
watch(calOpen, (open) => {
  if (open) document.addEventListener('pointerdown', onDocPointerDown, true)
  else document.removeEventListener('pointerdown', onDocPointerDown, true)
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocPointerDown, true))

defineExpose({ commit: normalize })
</script>

<template>
  <span ref="root" class="date-field" @focusout="onFocusOut">
    <input
      :id="id" ref="dateInput" v-model="text" class="input" type="text" inputmode="numeric"
      :placeholder="placeholder" autocomplete="off"
      @input="onInput" @blur="normalize" @keydown.enter.prevent="normalize" @pointerdown="onPointerDown"
    >
    <button
      ref="calBtn" type="button" class="date-picker-btn" aria-label="Open calendar" :aria-expanded="calOpen" aria-haspopup="dialog"
      @pointerdown="onBtnPointerDown" @click="onBtnClick"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    <input ref="nativePicker" class="native-picker" type="date" tabindex="-1" aria-hidden="true" :value="model" @input="syncFromPicker" @change="syncFromPicker" @blur="syncFromPicker">
    <!-- click.prevent: this sits inside a <label>; a click on its blank space must not jump to the text field. -->
    <span v-if="calOpen" class="cal" role="dialog" aria-label="Choose a date" data-testid="calendar" @keydown="onCalKey" @click.prevent>
      <span class="cal-head">
        <button type="button" class="cal-nav" aria-label="Previous month" @click="moveMonths(-1, false)">‹</button>
        <strong class="cal-title" aria-live="polite">{{ monthTitle }}</strong>
        <button type="button" class="cal-nav" aria-label="Next month" @click="moveMonths(1, false)">›</button>
      </span>
      <span class="cal-grid" role="grid" @keydown="onGridKey">
        <span v-for="w in WEEKDAYS" :key="w" class="cal-wd" :class="{ sun: w === 'Sun' }" aria-hidden="true">{{ w.slice(0, 2) }}</span>
        <button
          v-for="c in cells" :key="c.iso" type="button" class="cal-day"
          :class="{ out: !c.inMonth, sun: c.sunday, today: c.iso === todayIso, sel: c.iso === model }"
          :data-date="c.iso" :aria-label="c.label" :aria-pressed="c.iso === model" :tabindex="c.iso === focusDay ? 0 : -1"
          @click="pick(c.iso)"
        >{{ c.day }}</button>
      </span>
    </span>
    <span v-if="error" class="date-err" role="alert">{{ error }}</span>
  </span>
</template>

<style scoped>
.date-field { position: relative; display: block; }
.date-field .input { padding-right: 52px; }
.date-picker-btn { position: absolute; right: 2px; top: 2px; width: 44px; height: 44px; display: grid; place-items: center; border: 0; border-radius: var(--qm-radius-md); background: transparent; color: var(--color-secondary); }
.date-picker-btn:active, .date-picker-btn[aria-expanded="true"] { background: var(--color-secondary-container); }
.native-picker { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.date-err { display: block; color: var(--color-error); font-size: var(--qm-text-sm); font-weight: 600; margin: 4px 2px 0; }

.cal { position: absolute; z-index: 40; top: calc(100% + 4px); right: 0; width: 304px; max-width: calc(100vw - 32px); padding: var(--space-3); background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius-lg); box-shadow: var(--qm-shadow-lg); display: block; cursor: default; }
.cal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--space-2); }
.cal-title { font-size: var(--text-body); color: var(--color-on-surface); }
.cal-nav { width: 40px; height: 40px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-on-surface); font-size: 24px; line-height: 1; cursor: pointer; }
.cal-nav:hover { background: var(--color-surface-container); }
.cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
.cal-wd { text-align: center; font-size: var(--qm-text-xs); font-weight: 600; color: var(--color-text-muted); padding: 4px 0; }
.cal-day { height: 38px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-on-surface); font: inherit; font-size: var(--text-md); cursor: pointer; font-variant-numeric: tabular-nums; }
.cal-day:hover { background: var(--color-surface-container); }
.cal-day:focus-visible { outline: 2px solid var(--color-focus-ring); outline-offset: 1px; }
.cal-day.out { color: var(--color-text-muted); opacity: .6; }
.cal-wd.sun { color: var(--color-text-muted); }
.cal-day.today { box-shadow: inset 0 0 0 1.5px var(--color-primary); }
.cal-day.sel { background: var(--color-primary); color: var(--color-on-primary); font-weight: 700; }
</style>
