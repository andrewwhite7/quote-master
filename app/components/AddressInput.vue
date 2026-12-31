<script setup lang="ts">
// Address field with Google suggestions. If the server has no Google Maps
// key (or a request fails), it's still an ordinary address field.
import { ADDRESS_BLUR_CLOSE_MS, addressFromDetails, addressListBox, addressListContentHeight, addressPickMoved } from '~/utils/addressPick'
import {
  ADDRESS_DEBOUNCE_MS,
  AddressLookupGate,
  addressQueryReady,
  isAbortError,
  sessionSuggestionCache,
  type AddressSuggestion,
} from '~/utils/addressLookup'

const model = defineModel<string>({ required: true })
const props = withDefaults(defineProps<{ placeholder?: string, disabled?: boolean }>(), { placeholder: '123 Main St, Garland', disabled: false })

type Suggestion = AddressSuggestion
const { session } = useSession()
const api = useApi()
const uid = useId()
const listId = `addr-${uid}`
const open = ref(false)
const suggestions = ref<Suggestion[]>([])
const lookupGate = new AddressLookupGate()
const active = ref(-1)
const unavailable = ref(false)
const root = ref<HTMLElement>()
const list = ref<HTMLElement>()
const listPlace = ref<'below' | 'above'>('below')
const listMax = ref(480)
let timer: ReturnType<typeof setTimeout> | undefined
let sessionToken = ''
let blurT: ReturnType<typeof setTimeout> | undefined
/** Finger is on a suggestion. iOS blurs the field before the click arrives. */
let picking: { placeId: string, x: number, y: number } | null = null
let chosenId = ''
let rowResize: ResizeObserver | undefined
let placing = false

function newSession() {
  sessionToken = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)
}
function close() { open.value = false; active.value = -1 }

function reservedBottom() {
  if (typeof window === 'undefined') return 0
  const css = getComputedStyle(document.documentElement)
  const px = (name: string) => {
    const n = Number.parseFloat(css.getPropertyValue(name))
    return Number.isFinite(n) ? n : 0
  }
  return Math.max(px('--tabbar-h'), px('--safe-bottom') + px('--tabbar')) + px('--actionbar-h') + px('--syncchip-h')
}
function reservedTop() {
  if (typeof window === 'undefined') return 0
  const bar = document.querySelector('.topbar')
  return bar instanceof HTMLElement ? bar.getBoundingClientRect().bottom : 0
}
function visibleViewport() {
  const vv = window.visualViewport
  if (!vv) return { top: 0, height: window.innerHeight }
  return { top: vv.offsetTop, height: vv.height }
}
function placeList() {
  const el = root.value
  if (!el || typeof window === 'undefined') return
  const box = el.getBoundingClientRect()
  const view = visibleViewport()
  const next = addressListBox({
    fieldTop: box.top - view.top,
    fieldBottom: box.bottom - view.top,
    viewportHeight: view.height,
    reservedBottom: reservedBottom(),
    reservedTop: reservedTop(),
  })
  listPlace.value = next.place
  // Wrapped addresses vary in height. Fit every row when the viewport has
  // room; otherwise keep complete rows and a peek of the next one. The two
  // 1px list borders stay inside the measured height.
  const suggestionBottoms: number[] = []
  let creditBottom: number | undefined
  for (const row of Array.from(list.value?.children ?? [])) {
    if (!(row instanceof HTMLElement)) continue
    const bottom = row.offsetTop + row.offsetHeight + 2
    if (row.classList.contains('addr-credit')) creditBottom = bottom
    else suggestionBottoms.push(bottom)
  }
  placing = true
  listMax.value = addressListContentHeight({
    suggestionBottoms,
    creditBottom,
    maxHeight: next.maxHeight,
  }) || next.maxHeight
  placing = false
  observeRows()
}
function observeRows() {
  if (typeof ResizeObserver === 'undefined' || !list.value) return
  rowResize?.disconnect()
  rowResize = new ResizeObserver(() => {
    if (open.value && !placing) placeList()
  })
  for (const row of Array.from(list.value.children)) {
    if (row instanceof HTMLElement) rowResize.observe(row)
  }
}
function stopObservingRows() {
  rowResize?.disconnect()
  rowResize = undefined
}

function onInput(value: string) {
  model.value = value
  active.value = -1
  chosenId = ''
  clearTimeout(timer)
  lookupGate.cancel()
  if (unavailable.value || props.disabled || !addressQueryReady(value) || !session.member) { close(); return }
  const orgId = session.member.orgId
  const cached = sessionSuggestionCache.get(orgId, value)
  if (cached) {
    if (!sessionToken) newSession()
    suggestions.value = cached
    open.value = cached.length > 0
    return
  }
  if (!sessionToken) newSession()
  timer = setTimeout(async () => {
    const { seq: my, signal } = lookupGate.next()
    try {
      const r = await api<{ available: boolean, unavailable?: boolean, suggestions: Suggestion[] }>(
        `/api/address/suggestions?orgId=${encodeURIComponent(orgId)}&q=${encodeURIComponent(value)}&sessionToken=${encodeURIComponent(sessionToken)}`,
        'GET',
        undefined,
        { signal },
      )
      if (!lookupGate.isCurrent(my)) return // a newer keystroke already asked
      if (r.unavailable || !r.available) { unavailable.value = true; close(); return }
      sessionSuggestionCache.set(orgId, value, r.suggestions)
      suggestions.value = r.suggestions
      open.value = r.suggestions.length > 0
    } catch (e) {
      if (signal.aborted || isAbortError(e) || !lookupGate.isCurrent(my)) return
      // Suggestions are a convenience; a failed lookup must never block typing.
      unavailable.value = true
      close()
    }
  }, ADDRESS_DEBOUNCE_MS)
}

async function choose(s: Suggestion) {
  // pointerup and the following click both land here on a tap.
  if (chosenId === s.placeId) return
  chosenId = s.placeId
  model.value = s.text
  close()
  suggestions.value = []
  picking = null
  const token = sessionToken
  sessionToken = '' // the next address starts a new billing session
  if (!session.member) return
  try {
    const r = await api<{ available: boolean, address: string }>(
      `/api/address/details?orgId=${encodeURIComponent(session.member.orgId)}&placeId=${encodeURIComponent(s.placeId)}&sessionToken=${encodeURIComponent(token)}`, 'GET')
    // Details can name a different street than the row that was tapped.
    // Keep the suggestion the person chose when the streets disagree.
    if (r.address && chosenId === s.placeId) model.value = addressFromDetails(s.text, r.address)
  } catch { /* keep the suggestion text */ }
}

function dismissList() {
  // A suggestion request already in flight must not reopen the list.
  lookupGate.cancel()
  clearTimeout(timer)
  close()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (!open.value) return
    e.preventDefault()
    dismissList()
    return
  }
  if (!open.value || !suggestions.value.length) return
  if (e.key === 'ArrowDown') { e.preventDefault(); active.value = (active.value + 1) % suggestions.value.length }
  else if (e.key === 'ArrowUp') { e.preventDefault(); active.value = (active.value - 1 + suggestions.value.length) % suggestions.value.length }
  else if (e.key === 'Enter' && active.value >= 0) { e.preventDefault(); choose(suggestions.value[active.value]!) }
}
function onBlur() {
  clearTimeout(blurT)
  // Keep the list up while a tap is in flight, and longer than iOS's delayed click.
  blurT = setTimeout(() => { if (!picking) close() }, ADDRESS_BLUR_CLOSE_MS)
}
function onOptionPointerDown(e: PointerEvent, s: Suggestion) {
  // Keep focus on the field so Safari does not start the blur-close timer
  // before the tap finishes.
  e.preventDefault()
  picking = { placeId: s.placeId, x: e.clientX, y: e.clientY }
}
function onOptionPointerUp(e: PointerEvent, s: Suggestion) {
  const start = picking
  picking = null
  if (!start || start.placeId !== s.placeId) return
  if (addressPickMoved(e.clientX - start.x, e.clientY - start.y)) return
  void choose(s)
}
function onOptionPointerCancel() { picking = null }
function onWindowKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) {
    e.preventDefault()
    dismissList()
  }
}
function onWinMove() {
  if (!open.value) return
  placeList()
  requestAnimationFrame(() => { if (open.value) placeList() })
}
watch(suggestions, () => { if (open.value) placeList() }, { flush: 'post' })
watch(open, (isOpen) => {
  if (typeof window === 'undefined') return
  if (isOpen) {
    window.addEventListener('keydown', onWindowKey)
    window.addEventListener('resize', onWinMove)
    window.addEventListener('scroll', onWinMove, true)
    window.visualViewport?.addEventListener('resize', onWinMove)
    window.visualViewport?.addEventListener('scroll', onWinMove)
    void nextTick(() => {
      placeList()
      requestAnimationFrame(() => { if (open.value) placeList() })
    })
  } else {
    stopObservingRows()
    window.removeEventListener('keydown', onWindowKey)
    window.removeEventListener('resize', onWinMove)
    window.removeEventListener('scroll', onWinMove, true)
    window.visualViewport?.removeEventListener('resize', onWinMove)
    window.visualViewport?.removeEventListener('scroll', onWinMove)
  }
})
onBeforeUnmount(() => {
  lookupGate.cancel()
  clearTimeout(timer)
  clearTimeout(blurT)
  stopObservingRows()
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKey)
    window.removeEventListener('resize', onWinMove)
    window.removeEventListener('scroll', onWinMove, true)
    window.visualViewport?.removeEventListener('resize', onWinMove)
    window.visualViewport?.removeEventListener('scroll', onWinMove)
  }
})
</script>

<template>
  <div ref="root" class="addr-input">
    <input
      class="input"
      :value="model"
      :placeholder="placeholder"
      :disabled="disabled"
      type="text"
      autocomplete="street-address"
      autocapitalize="words"
      role="combobox"
      aria-autocomplete="list"
      :aria-expanded="open"
      :aria-controls="listId"
      :aria-activedescendant="active >= 0 ? `${listId}-${active}` : undefined"
      :aria-describedby="unavailable ? `${listId}-hint` : undefined"
      :title="model || undefined"
      @input="onInput(($event.target as HTMLInputElement).value)"
      @keydown="onKeydown"
      @focus="open = suggestions.length > 0"
      @blur="onBlur"
    >
    <p v-if="unavailable" :id="`${listId}-hint`" class="addr-hint" data-testid="address-suggestions-unavailable">Address suggestions are unavailable right now. Type the full address.</p>
    <div
      v-if="open"
      :id="listId"
      ref="list"
      class="addr-list"
      :class="{ above: listPlace === 'above' }"
      :style="{ maxHeight: `${listMax}px` }"
      role="listbox"
      aria-label="Address suggestions"
    >
      <button
        v-for="(s, i) in suggestions" :id="`${listId}-${i}`" :key="s.placeId" type="button" role="option"
        class="addr-option" :class="{ active: i === active }" :aria-selected="i === active"
        @pointerdown="onOptionPointerDown($event, s)"
        @pointerup="onOptionPointerUp($event, s)"
        @pointercancel="onOptionPointerCancel"
        @mousedown.prevent
        @click="choose(s)"
      >{{ s.text }}</button>
      <div class="addr-credit">Powered by Google</div>
    </div>
  </div>
</template>

<style scoped>
.addr-input { position: relative; min-width: 0; }
.addr-input .input { overflow: hidden; text-overflow: ellipsis; }
.addr-hint { margin: 6px 2px 0; font-size: var(--qm-text-sm); line-height: 1.35; color: var(--ink-3); }
.addr-list {
  /* Above the tab bar and docked action bars so a suggestion is never covered. */
  position: absolute; left: 0; right: 0; top: 100%; margin-top: 4px; z-index: 26;
  background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius-md); box-shadow: var(--qm-shadow-lg);
  overflow: auto; overscroll-behavior: contain; scroll-snap-type: y proximity;
}
.addr-list.above { top: auto; bottom: 100%; margin-top: 0; margin-bottom: 4px; }
.addr-option {
  display: block; width: 100%; min-height: 46px; padding: 11px 14px; border: 0; border-bottom: 1px solid var(--line-2);
  background: var(--color-surface); text-align: left; font-size: var(--text-body); color: var(--ink);
  overflow-wrap: anywhere; scroll-snap-align: end;
}
.addr-option.active,
.addr-option:active { background: var(--blue-soft); }
.addr-credit { scroll-snap-align: end; padding: 7px 12px; font-size: var(--qm-text-xs); color: var(--ink-3); text-align: right; }
</style>
