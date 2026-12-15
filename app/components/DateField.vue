<script setup lang="ts">
// A date field that takes typed dates AND has a calendar. The stored value
// is always YYYY-MM-DD. Typing MM/DD/YYYY or YYYY-MM-DD is accepted.
//
// One calendar everywhere: the in-page month grid. A finger tap on the field
// or the calendar button opens it. A mouse click or keyboard press on the
// button opens the same grid and moves focus into it. A mouse click in the
// text field only places the cursor, so typed dates are not swallowed.
//
// The native date input is not used. showPicker() on a hidden input opens
// the iPhone picker and then loses it: the tap focuses this text field, the
// date input blurs, and WKWebView dismisses the picker before a day is chosen.
// That happened on every screen that uses this field (jobs, warranties,
// equipment), which is why keeping one form row mounted did not fix it.
//
// commit() is the save-time contract: it reads what is on screen, so a date
// is never lost to a missed input event.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fieldGesture, parseDate, placeCalendar } from '~/utils/dateField'

const model = defineModel<string>({ default: '' })
const props = withDefaults(defineProps<{
  id?: string
  placeholder?: string
  /** YYYY-MM-DD. Later days stay in the calendar but cannot be chosen. */
  max?: string
  /** The parent rejected the current value, for example a future completion date. */
  invalid?: boolean
  /** Id of the parent's error text, when this field has no error of its own. */
  describedBy?: string
  /** Show the date as MM/DD/YYYY, the way it is typed, instead of the stored YYYY-MM-DD. */
  us?: boolean
}>(), {
  us: false,
  id: 'date',
  placeholder: 'MM/DD/YYYY',
  max: '',
  invalid: false,
  describedBy: '',
})
const emit = defineEmits<{ invalid: [boolean] }>()

const shown = (iso: string) => {
  const m = props.us ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso
}
const text = ref(shown(model.value))
const root = ref<HTMLElement>()
const dateInput = ref<HTMLInputElement>()
const calBtn = ref<HTMLButtonElement>()
const calEl = ref<HTMLElement>()
const error = ref('')
// While a finger is choosing a day, the field is read-only so iOS cannot
// open the keyboard on top of the calendar if the tap also focuses it.
const lockTyping = ref(false)
const calId = computed(() => `${props.id}-cal`)

// Outside changes show up here; what you're typing stays as typed until you leave the field.
watch(model, (v) => { if (v !== text.value && v !== parseDate(text.value)) text.value = shown(v) })

function editing() {
  return document.activeElement === dateInput.value && !lockTyping.value
}
function onInput(e: Event) {
  const next = (e.target as HTMLInputElement | null)?.value
  if (typeof next === 'string' && next !== text.value) text.value = next
  const iso = parseDate(text.value)
  const bad = text.value.trim() !== '' && iso === null
  error.value = ''
  emit('invalid', bad)
  if (!bad) model.value = iso ?? ''
}
function normalize(): boolean {
  // Read the DOM, not just the ref: v-model can lag (keyboard composition, autofill).
  if (dateInput.value && dateInput.value.value !== text.value) text.value = dateInput.value.value
  const iso = parseDate(text.value)
  if (iso === null) { error.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; emit('invalid', true); return false }
  error.value = ''
  emit('invalid', false)
  model.value = iso
  text.value = shown(iso)
  return true
}
function setDate(iso: string) {
  model.value = iso
  text.value = shown(iso)
  error.value = ''
  emit('invalid', false)
}
function lockField() {
  // Set the DOM property now. Vue applies :readonly on the next render, which
  // is too late: iOS decides whether to open the keyboard during this tap.
  lockTyping.value = true
  if (dateInput.value) dateInput.value.readOnly = true
}
function allowTyping() {
  lockTyping.value = false
  if (dateInput.value) dateInput.value.readOnly = false
  closeCal()
  nextTick(() => dateInput.value?.focus())
}

// Touchstart is registered non-passive so preventDefault can run before iOS
// focuses the field. Pointerdown repeats the open for pens and for browsers
// that do not emit touchstart. touchOpened stops the second event from
// seeing an already-open calendar and closing it.
let touchOpened = false
function onFieldTouchStart(e: TouchEvent) {
  if (fieldGesture('touch', editing(), calOpen.value) !== 'open') return
  lockField()
  if (e.cancelable) e.preventDefault()
  openCal(false)
  touchOpened = true
}
function onPointerDown(e: PointerEvent) {
  if (e.pointerType === 'mouse') return
  if (e.pointerType === 'touch' && touchOpened) { touchOpened = false; return }
  const gesture = fieldGesture(e.pointerType, editing(), calOpen.value)
  if (gesture === 'type') return
  if (gesture === 'close-to-type') { allowTyping(); return }
  lockField()
  if (e.cancelable) e.preventDefault()
  openCal(false)
}
function clearTouchOpen() { touchOpened = false }

// ---- calendar button: same in-page calendar for touch, mouse, and keyboard
let btnPointer = ''
function onBtnPointerDown(e: PointerEvent) { btnPointer = e.pointerType }
function onBtnClick() {
  const touch = btnPointer === 'touch' || btnPointer === 'pen'
  btnPointer = ''
  if (touch) { lockField(); dateInput.value?.blur() }
  if (calOpen.value) closeCal(!touch)
  else openCal(!touch)
}

// ---- in-page calendar
const pad2 = (n: number) => String(n).padStart(2, '0')
const isoOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const dateOf = (iso: string) => new Date(`${iso}T12:00:00`)
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const calOpen = ref(false)
const openedByTouch = ref(false)
const focusDay = ref('') // the day that holds keyboard focus in the grid
const calStyle = ref<Record<string, string>>({})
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

function place() {
  const anchor = root.value?.getBoundingClientRect()
  if (!anchor) return
  const box = placeCalendar(anchor, { width: window.innerWidth, height: window.innerHeight }, openedByTouch.value)
  calStyle.value = {
    top: `${box.top}px`,
    left: `${box.left}px`,
    width: `${box.width}px`,
    maxHeight: `${box.maxHeight}px`,
  }
}
function openCal(focus: boolean) {
  if (calOpen.value) return
  openedByTouch.value = !focus
  todayIso.value = isoOf(new Date())
  focusDay.value = model.value || parseDate(text.value) || todayIso.value
  place()
  calOpen.value = true
  nextTick(() => {
    place()
    if (focus) calEl.value?.querySelector<HTMLButtonElement>(`.cal-day[data-date="${focusDay.value}"]`)?.focus()
  })
}
function closeCal(refocus = false) {
  calOpen.value = false
  openedByTouch.value = false
  if (refocus) calBtn.value?.focus()
}
function blocked(iso: string) {
  return !!props.max && iso > props.max
}
function pick(iso: string) {
  if (blocked(iso)) return
  const refocus = !openedByTouch.value
  setDate(iso)
  closeCal(refocus)
}
function focus() { dateInput.value?.focus() }
function moveDays(n: number) {
  const d = dateOf(focusDay.value)
  d.setDate(d.getDate() + n)
  focusDay.value = isoOf(d)
  nextTick(() => calEl.value?.querySelector<HTMLButtonElement>(`.cal-day[data-date="${focusDay.value}"]`)?.focus())
}
function moveMonths(n: number, focus = true) {
  const d = dateOf(focusDay.value)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, last))
  focusDay.value = isoOf(d)
  if (focus) nextTick(() => calEl.value?.querySelector<HTMLButtonElement>(`.cal-day[data-date="${focusDay.value}"]`)?.focus())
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
function eventInside(node: Node | null) {
  if (!node) return false
  return !!root.value?.contains(node) || !!calEl.value?.contains(node)
}
// Close when a press or focus goes somewhere else. A press on a day is inside
// the calendar, so the day's click always lands. No relatedTarget means focus
// went nowhere (Safari does not focus tapped buttons): keep it open.
function onDocPointerDown(e: PointerEvent) {
  if (calOpen.value && !eventInside(e.target as Node)) closeCal()
}
function onFocusOut(e: FocusEvent) {
  const to = e.relatedTarget as Node | null
  if (to && !eventInside(to)) closeCal()
}
function onScroll(e: Event) {
  const t = e.target
  if (t instanceof Node && calEl.value?.contains(t)) return
  place()
}
let listening = false
function attachCalListeners() {
  if (listening) return
  listening = true
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onCalKey, true)
  window.addEventListener('resize', place)
  document.addEventListener('scroll', onScroll, true)
}
function detachCalListeners() {
  if (!listening) return
  listening = false
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onCalKey, true)
  window.removeEventListener('resize', place)
  document.removeEventListener('scroll', onScroll, true)
}
watch(calOpen, (open) => { if (open) attachCalListeners(); else detachCalListeners() })
onMounted(() => dateInput.value?.addEventListener('touchstart', onFieldTouchStart, { passive: false }))
onBeforeUnmount(() => {
  dateInput.value?.removeEventListener('touchstart', onFieldTouchStart)
  detachCalListeners()
})

defineExpose({ commit: normalize, focus })
</script>

<template>
  <span ref="root" class="date-field" @focusout="onFocusOut">
    <input
      :id="id" ref="dateInput" v-model="text" class="input" type="text" inputmode="numeric"
      :placeholder="placeholder" :readonly="lockTyping" autocomplete="off"
      :aria-invalid="error || invalid ? 'true' : undefined"
      :aria-describedby="error ? `${id}-err` : (invalid && describedBy ? describedBy : undefined)"
      @input="onInput" @blur="normalize" @keydown.enter.prevent="normalize"
      @pointerdown="onPointerDown" @pointerup="clearTouchOpen" @pointercancel="clearTouchOpen"
    >
    <button
      ref="calBtn" type="button" class="date-picker-btn" aria-label="Open calendar"
      :aria-expanded="calOpen" :aria-controls="calOpen ? calId : undefined" aria-haspopup="dialog"
      @pointerdown="onBtnPointerDown" @click="onBtnClick"
    >
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    <Teleport to="body">
      <span
        v-if="calOpen" :id="calId" ref="calEl" class="cal" :class="{ touch: openedByTouch }" :style="calStyle"
        role="dialog" aria-label="Choose a date" data-testid="calendar"
        @keydown="onCalKey" @focusout="onFocusOut"
      >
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
            :disabled="blocked(c.iso)"
            @click="pick(c.iso)"
          >{{ c.day }}</button>
        </span>
        <button v-if="openedByTouch" type="button" class="cal-type" @click="allowTyping">Type the date</button>
      </span>
    </Teleport>
    <span v-if="error" :id="`${id}-err`" class="date-err" role="alert">{{ error }}</span>
  </span>
</template>

<style scoped>
.date-field { position: relative; display: block; }
.date-field .input { padding-right: 52px; }
.date-field .input[readonly] {
  background: var(--color-surface);
  color: var(--color-on-surface);
  opacity: 1;
  -webkit-text-fill-color: var(--color-on-surface);
}
.date-picker-btn { position: absolute; right: 2px; top: 2px; width: 44px; height: 44px; display: grid; place-items: center; border: 0; border-radius: var(--qm-radius-md); background: transparent; color: var(--color-secondary); touch-action: manipulation; }
.date-picker-btn:active, .date-picker-btn[aria-expanded="true"] { background: var(--color-secondary-container); }
.date-err { display: block; color: var(--color-error); font-size: var(--qm-text-sm); font-weight: 600; margin: 4px 2px 0; }

.cal {
  position: fixed; z-index: 65; padding: var(--space-3); box-sizing: border-box;
  background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius-lg);
  box-shadow: var(--qm-shadow-lg); display: block; cursor: default; overflow: auto; overscroll-behavior: contain;
  touch-action: manipulation; -webkit-user-select: none; user-select: none;
}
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
.cal-day:disabled { opacity: .35; cursor: default; }
.cal-day:disabled:hover { background: transparent; }
.cal.touch .cal-nav { width: 44px; min-height: 44px; height: 44px; font-size: 16px; }
.cal.touch .cal-day { width: 100%; min-height: 44px; height: 44px; font-size: 16px; }
.cal-type {
  display: flex; align-items: center; justify-content: center; width: 100%; min-height: 44px; margin-top: 8px;
  border: 0; border-top: 1px solid var(--line); background: transparent; color: var(--color-secondary);
  font: inherit; font-size: 16px; font-weight: 600; cursor: pointer;
}
</style>
