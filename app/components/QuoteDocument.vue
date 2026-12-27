<script setup lang="ts">
// The customer-facing quote. Used on-device (hand the iPad over) and from a
// shared link. It only ever receives SharedQuote, which has no costs in it.
//
// Two views of the same options:
// - Walkthrough: one option per screen, top-down (most complete first), the way
//   Crisara and Mello teach it: build bottom-up, present top-down, explain each
//   one, then let the customer choose. Default when presenting on your device.
// - Overview: every option side by side ("write the options down"), then
//   extras, then approve. Default for shared links, and where the walkthrough ends.
//
// Visual rules: the dark card is always the customer's current choice, and
// the ribbon marks the one option you recommend.
import type { SharedQuote } from '~/utils/types'
import { money } from '~/utils/helpers'
import { financingFromQuote, formatFinancingNote } from '~/utils/financing'
import { expiryLabel } from '~/utils/expiry'
import { CONSENT_TEXT } from '~/utils/esign'
import { approvalMoment, customerLinePrices, presentOptions, showsAddonPrice, showsLineBreakdown, startingOptionId, type DepositFact } from '~/utils/estimatePresent'
import { customerConfirmation, type PublicHandoff } from '~/utils/customerHandoff'
import { callUrl } from '~/utils/phone'

export interface ApprovePayload {
  optionId: string
  addOnIds: string[]
  total: number
  signedName: string
  signature: string
  consent: string
}

const props = defineProps<{
  quote: SharedQuote
  /** 'device': handed over on your iPad/phone. 'link': the customer's own phone. */
  mode: 'device' | 'link'
  approved?: { optionId: string, signedName: string, at: string, total: number, addOnIds?: string[] } | null
  /** Past its valid-for date: show the quote, but no signing. */
  expired?: boolean
  /** The customer or owner declined this quote. */
  declined?: boolean
  /** The owner edited the quote after this link version was sent. */
  superseded?: boolean
  /** Link mode: the parent is sending the approval (shows a spinner / error). */
  busy?: boolean
  error?: string
  /**
   * Deposit already stored on the invoice, if one exists.
   * Null means we looked and nothing was requested.
   */
  deposit?: DepositFact | null
  /** Customer-safe schedule and pay-link fields after approval. */
  handoff?: PublicHandoff | null
}>()

const emit = defineEmits<{ approve: [payload: ApprovePayload], decline: [] }>()

const q = computed(() => {
  const raw = props.quote
  const b = raw?.b
  return {
    ...raw,
    o: Array.isArray(raw?.o) ? raw.o : [],
    a: Array.isArray(raw?.a) ? raw.a : [],
    c: { name: raw?.c?.name ?? '', address: raw?.c?.address ?? '' },
    t: raw?.t ?? '',
    note: raw?.note ?? '',
    n: raw?.n ?? 0,
    d: raw?.d ?? '',
    /** #25: per-line prices only when this quote's breakdown flag is on. */
    si: raw?.si === true,
    b: {
      businessName: b?.businessName ?? '',
      phone: b?.phone ?? '',
      email: b?.email ?? '',
      website: b?.website ?? '',
      license: b?.license ?? '',
      validDays: b?.validDays || 30,
      terms: b?.terms ?? '',
      preparedBy: b?.preparedBy ?? '',
      rating: b?.rating ?? '',
      reviewCount: b?.reviewCount ?? '',
      presentOrder: b?.presentOrder ?? 'high-low',
      brand: b?.brand,
      logo: b?.logo,
    },
  }
})

const presented = computed(() => presentOptions(q.value.o, q.value.b.presentOrder))
const shownOptions = computed(() => presented.value.filter((opt) => !props.approved || opt.id === props.approved.optionId))
const financing = computed(() => financingFromQuote(q.value))
const financingNote = computed(() => financing.value && presented.value.some(o => o.total > 0)
  ? formatFinancingNote(financing.value)
  : '')

// One option is already the customer's choice. More than one waits for a tap.
const selectedId = ref<string | undefined>(startingOptionId(props.approved?.optionId, presented.value.map((o) => o.id)))
const addOns = computed(() => q.value.a.filter((a) => a && typeof a.id === 'string'))
const addOnSel = reactive<Record<string, boolean>>({})
for (const a of addOns.value) addOnSel[a.id] = !!a.selected
function syncApprovedAddOns() {
  const ids = props.approved?.addOnIds
  if (!props.approved || !Array.isArray(ids)) return
  for (const a of addOns.value) addOnSel[a.id] = ids.includes(a.id)
}
syncApprovedAddOns()
watch(() => props.approved, () => syncApprovedAddOns())
const approvedAddOnNames = computed(() => {
  if (!props.approved) return [] as string[]
  return addOns.value.filter((a) => addOnSel[a.id]).map((a) => (typeof a.name === 'string' ? a.name.trim() : '')).filter(Boolean)
})

function addonPrice(id: string): number | null {
  const price = addOns.value.find((a) => a.id === id)?.price
  return showsAddonPrice(price) ? price : null
}
const selected = computed(() => presented.value.find((o) => o.id === selectedId.value))
const addOnTotal = computed(() => addOns.value.reduce((s, a) => s + (addOnSel[a.id] ? (addonPrice(a.id) ?? 0) : 0), 0))
const total = computed(() => (selected.value ? selected.value.total : 0) + addOnTotal.value)
const openItems = reactive<Record<string, boolean>>({})
function linePrices(id: string) {
  return customerLinePrices(q.value.o.find((o) => o.id === id), q.value.si)
}
/** Same breakdown rule on the walkthrough and the side-by-side view. */
function showBreakdown(id: string) {
  return showsLineBreakdown(q.value.o.find((o) => o.id === id), q.value.si)
}
const choosing = computed(() => !props.approved && !props.expired && !props.declined && !props.superseded)
// The full-screen moment is for the approval that just happened, not a later visit.
const momentOpen = ref(false)
const momentTitle = ref<HTMLElement | null>(null)
const approvedBanner = ref<HTMLElement | null>(null)
let restoreFocus: HTMLElement | null = null
function onMomentKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && momentOpen.value) {
    e.preventDefault()
    momentOpen.value = false
  }
}
watch(momentOpen, (open) => {
  if (open) {
    const current = document.activeElement
    restoreFocus = current instanceof HTMLElement ? current : null
    document.documentElement.style.overflow = 'hidden'
    document.addEventListener('keydown', onMomentKey)
    nextTick(() => momentTitle.value?.focus())
  } else {
    document.removeEventListener('keydown', onMomentKey)
    document.documentElement.style.overflow = ''
    const back = restoreFocus
    restoreFocus = null
    nextTick(() => {
      if (back?.isConnected) back.focus()
      else approvedBanner.value?.focus()
    })
  }
})
const moment = computed(() => props.approved
  ? approvalMoment({
      optionName: presented.value.find((o) => o.id === props.approved!.optionId)?.name,
      signedName: props.approved.signedName,
      deposit: props.deposit,
    })
  : null)
const confirmation = computed(() => props.approved
  ? customerConfirmation({
      optionName: presented.value.find((o) => o.id === props.approved!.optionId)?.name,
      total: props.approved.total,
      addOnNames: approvedAddOnNames.value,
      addOnIds: props.approved.addOnIds,
      deposit: props.deposit,
      handoff: props.handoff,
      phone: q.value.b.phone,
    })
  : null)

const fmtDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
const validUntil = computed(() => expiryLabel(q.value.d, q.value.b.validDays || 30))
const issued = computed(() => {
  const d = new Date(q.value.d)
  return Number.isNaN(d.getTime()) ? '' : fmtDate(d)
})
/** No logo: the business's initials on the same tile. */
const initials = computed(() => (q.value.b.businessName || '').split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '★')
const tel = computed(() => callUrl(q.value.b.phone))
const updateHref = computed(() => {
  const subject = `Please update quote #${q.value.n}`
  return q.value.b.email
    ? `mailto:${q.value.b.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(`Hi, could you send me an updated version of quote #${q.value.n}? Thanks.`)}`
    : tel.value
})
const dollars = (n: number) => money(n).replace('$', '')

// ---------------- view switching ----------------
const view = ref<'walk' | 'all'>(props.mode === 'device' && !props.approved && q.value.o.length > 1 ? 'walk' : 'all')
watch(() => props.approved, (next) => { if (next) view.value = 'all' })
const slide = ref(0)
const slides = ref<HTMLElement>()

function goSlide(i: number) {
  slide.value = Math.max(0, Math.min(presented.value.length - 1, i))
  const el = slides.value
  if (el) el.scrollTo({ left: el.clientWidth * slide.value, behavior: 'smooth' })
}
function onSlideScroll() {
  const el = slides.value
  if (!el || !el.clientWidth) return
  slide.value = Math.round(el.scrollLeft / el.clientWidth)
}
// Rotating the iPad changes the slide width; keep the same option on screen.
function onResize() {
  if (view.value === 'walk' && slides.value) slides.value.scrollLeft = slides.value.clientWidth * slide.value
}
onMounted(() => addEventListener('resize', onResize))
onBeforeUnmount(() => {
  removeEventListener('resize', onResize)
  document.removeEventListener('keydown', onMomentKey)
  document.removeEventListener('keydown', onSignKey)
  document.documentElement.style.overflow = ''
})
function showAll() {
  view.value = 'all'
  window.scrollTo({ top: 0 })
}
function walk() {
  view.value = 'walk'
  slide.value = 0
  window.scrollTo({ top: 0 })
  nextTick(() => slides.value?.scrollTo({ left: 0 }))
}
/** "I'll take this one" from the walkthrough: select it and move on to extras + approve. */
function chooseFromWalk(id: string) {
  selectedId.value = id
  showAll()
}
function choose(id: string) {
  if (!props.approved && !props.expired && !props.declined && !props.superseded) selectedId.value = id
}

// ---------------- approval ----------------
const showSign = ref(false)
const signTitle = ref<HTMLElement | null>(null)
let restoreSignFocus: HTMLElement | null = null
function closeSign() {
  showSign.value = false
}
/** A backdrop tap must not throw away ink already on the pad. */
function backdropSign() {
  if (pad.value && !pad.value.empty) return
  closeSign()
}
function onSignKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && showSign.value) {
    e.preventDefault()
    closeSign()
  }
}
watch(showSign, (open) => {
  if (open) {
    const current = document.activeElement
    restoreSignFocus = current instanceof HTMLElement ? current : null
    document.addEventListener('keydown', onSignKey)
    nextTick(() => signTitle.value?.focus())
  } else {
    document.removeEventListener('keydown', onSignKey)
    const back = restoreSignFocus
    restoreSignFocus = null
    nextTick(() => { if (back?.isConnected) back.focus() })
  }
})
const confirmingDecline = ref(false)
const barEl = ref<HTMLElement | null>(null)
useBarHeight(barEl, '--quote-bar-h')
const signedName = ref(q.value.c.name)
const pad = ref<{ toDataURL: () => string | undefined, clear: () => void, empty: boolean, applyTypedName: (name: string) => boolean }>()
const padEmpty = ref(true)
/** True only while the pad shows a typed-name image (not freehand ink). */
const typedSig = ref(false)
const nameHint = ref('')
const consented = ref(false)
const canConfirm = computed(() => signedName.value.trim().length > 1 && consented.value && !padEmpty.value && !props.busy)
function onPadChange(empty: boolean) {
  padEmpty.value = empty
  if (empty) typedSig.value = false
}
function onPadDrawn() {
  typedSig.value = false
  nameHint.value = ''
}
function useTypedSignature() {
  const name = signedName.value.trim()
  if (name.length < 2) {
    nameHint.value = 'Enter your full name (at least 2 characters) to use a typed signature.'
    return
  }
  nameHint.value = ''
  // Don't silently wipe freehand ink — ask first.
  if (!padEmpty.value && !typedSig.value) {
    if (!window.confirm('Replace your drawn signature with a typed one?')) return
  }
  if (pad.value?.applyTypedName(name)) typedSig.value = true
}
function onPadActivate() {
  useTypedSignature()
}
function clearPad() {
  pad.value?.clear()
  typedSig.value = false
  nameHint.value = ''
}
// Keep the typed signature PNG in sync with the printed name.
watch(signedName, (next) => {
  const name = next.trim()
  if (!typedSig.value) {
    if (name.length >= 2) nameHint.value = ''
    return
  }
  if (name.length < 2) {
    nameHint.value = 'Enter your full name (at least 2 characters) to use a typed signature.'
    return
  }
  nameHint.value = ''
  // applyTypedName clears then redraws (emits empty briefly); restore typed flag.
  if (pad.value?.applyTypedName(name)) typedSig.value = true
})
// Link mode: the sheet stays open until the server confirms (or shows why not).
watch(() => props.approved, (next, prev) => {
  if (next) showSign.value = false
  if (next && !prev) momentOpen.value = true
})
watch(() => props.declined, (value) => { if (value) confirmingDecline.value = false })

function closeMoment() { momentOpen.value = false }
defineExpose({ closeMoment })

function confirm() {
  if (!selected.value || !canConfirm.value) return
  if (props.mode === 'device') showSign.value = false
  emit('approve', {
    optionId: selected.value.id,
    addOnIds: addOns.value.filter((a) => addOnSel[a.id]).map((a) => a.id),
    total: total.value,
    signedName: signedName.value.trim(),
    signature: pad.value!.toDataURL()!,
    consent: CONSENT_TEXT,
  })
}
</script>

<template>
  <div class="doc">
  <div class="doc-main" :inert="momentOpen || showSign ? true : undefined">
    <header class="hero" :class="{ compact: view === 'walk' }">
      <div class="wrap top">
        <div class="brand">
          <span class="logo-tile" :class="{ mono: !q.b.logo }">
            <img v-if="q.b.logo" :src="q.b.logo" :alt="`${q.b.businessName} logo`" data-testid="doc-logo">
            <span v-else aria-hidden="true">{{ initials }}</span>
          </span>
          <div>
            <div class="brand-name">{{ q.b.businessName }}</div>
            <div class="brand-sub">{{ q.b.website }}<template v-if="q.b.license"> · Lic. {{ q.b.license }}</template></div>
          </div>
        </div>
        <div class="row" style="gap:12px">
          <div class="meta">
            <div class="qnum">Quote #{{ q.n }}</div>
            <div v-if="issued">{{ issued }}</div>
            <div v-if="validUntil" class="valid-until">Valid until {{ validUntil }}</div>
          </div>
          <slot name="corner" />
        </div>
      </div>

      <div v-if="view === 'all'" class="wrap headline">
        <div class="eyebrow">{{ q.c.name ? `Prepared for ${q.c.name}` : 'Your quote' }}</div>
        <h1>{{ q.t }}</h1>
        <div v-if="q.c.address" class="addr">{{ q.c.address }}</div>
        <div class="trust">
          <span v-if="q.b.rating" class="pill"><span class="stars">★★★★★</span> {{ q.b.rating }}<template v-if="q.b.reviewCount"> · {{ q.b.reviewCount }} Google reviews</template></span>
          <span v-if="q.b.preparedBy" class="pill">Prepared by {{ q.b.preparedBy }}</span>
        </div>
      </div>
    </header>

    <!-- ================= WALKTHROUGH: one option at a time ================= -->
    <section v-if="view === 'walk'" class="walk">
      <div class="wrap walk-head">
        <div>
          <div class="eyebrow dark">{{ q.t }}<template v-if="q.c.name"> · {{ q.c.name }}</template></div>
          <div class="walk-count">Option {{ slide + 1 }} of {{ presented.length }}</div>
        </div>
        <button class="btn ghost see-all" @click="showAll"><span class="long">See all side by side</span><span class="short">See all</span></button>
      </div>

      <div ref="slides" class="slides" @scroll.passive="onSlideScroll">
        <div v-for="o in presented" :key="o.id" class="slide">
          <article class="big" :class="{ rec: o.recommended }">
            <div v-if="o.recommended && o.badge" class="ribbon">★ {{ o.badge }}</div>
            <div class="big-main">
            <div v-if="o.tier" class="tier">{{ o.tier }}</div>
            <h2 class="big-name">{{ o.name }}</h2>
            <p v-if="o.tagline" class="big-tag">{{ o.tagline }}</p>
            <div class="big-price tabular"><sup>$</sup>{{ dollars(o.total) }}</div>
            <FinancingPreview :total="o.total" :months="financing?.months" :apr="financing?.apr" :apr-max="financing?.aprMax" />
            <div v-if="o.warranty" class="warranty big-w"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Z" fill="currentColor" opacity=".18" /><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Zm-3 10 2 2 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>{{ o.warranty }}</div>
            </div>
            <div class="big-detail">
            <ul v-if="o.benefits.length" class="big-features">
              <li v-for="(f, k) in o.benefits" :key="k">
                <svg viewBox="0 0 20 20" width="24" height="24" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="currentColor" opacity=".15" /><path d="M6 10.4l2.6 2.6L14 7.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                <span>{{ f }}</span>
              </li>
            </ul>
            <div v-if="showBreakdown(o.id)" class="items">
              <button type="button" class="items-toggle" @click="openItems[o.id] = !openItems[o.id]">
                {{ openItems[o.id] ? 'Hide' : 'See' }} price breakdown <span :class="{ flip: openItems[o.id] }">⌄</span>
              </button>
              <table v-if="openItems[o.id]">
                <tr v-for="(it, k) in linePrices(o.id)" :key="k">
                  <td>{{ it.name }}</td>
                  <td v-if="it.price != null" class="tabular">{{ money(it.price) }}</td>
                </tr>
              </table>
            </div>
            </div>
            <button class="btn take" @click="chooseFromWalk(o.id)">Choose this option</button>
          </article>
        </div>
      </div>

      <p v-if="financingNote" class="wrap financing-note">{{ financingNote }}</p>

      <div class="wrap walk-nav no-print">
        <button class="btn nav" :disabled="slide === 0" @click="goSlide(slide - 1)"><UIcon name="i-lucide-chevron-left" class="size-5" />Back</button>
        <div class="steps">
          <button v-for="(o, i) in presented" :key="o.id" :class="{ on: i === slide }" :aria-label="o.name" @click="goSlide(i)" />
        </div>
        <button v-if="slide < presented.length - 1" class="btn primary nav" @click="goSlide(slide + 1)">Next<UIcon name="i-lucide-chevron-right" class="size-5" /></button>
        <button v-else class="btn primary nav" @click="showAll">Compare all</button>
      </div>
    </section>

    <!-- ================= OVERVIEW: all options side by side ================= -->
    <main v-else class="wrap body">
      <div v-if="approved && !momentOpen" ref="approvedBanner" class="approved-banner" tabindex="-1">
        <div class="tick"><UIcon name="i-lucide-check" class="size-5" /></div>
        <div class="approved-body">
          <strong>Approved by {{ approved.signedName }}</strong>
          <div class="muted">{{ new Date(approved.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}</div>
          <CustomerHandoff
            v-if="confirmation"
            :state="confirmation"
            :business-name="q.b.businessName"
            :phone="q.b.phone"
            :date="handoff?.scheduledDate"
            :in-person="mode === 'device'"
          />
          <slot name="approved-actions" />
        </div>
      </div>

      <div v-if="declined && !approved" class="declined-banner" role="status">
        <strong>This quote was declined.</strong>
        <p>It can no longer be approved. Contact {{ q.b.businessName }} if you’d like a new version.</p>
        <a class="btn" :href="updateHref">Contact us</a>
      </div>

      <div v-if="superseded && !approved && !declined" class="expired-banner" role="status">
        <strong>This quote was updated.</strong>
        <p>This link shows an older version and can’t be approved. Ask us to send the latest quote.</p>
        <a class="btn primary" :href="updateHref">Request the latest quote</a>
      </div>

      <div v-if="expired && !approved && !declined && !superseded" class="expired-banner" role="status">
        <strong>This quote has expired.</strong>
        <p>It was valid until {{ validUntil }}. Ask us for an updated quote and we'll send a new one.</p>
        <a class="btn primary" :href="updateHref">Request an updated quote</a>
      </div>

      <div v-if="q.note" class="note">
        <div class="note-from">A note from {{ q.b.preparedBy || q.b.businessName }}</div>
        {{ q.note }}
      </div>

      <p v-if="!presented.length" class="note" role="status">This quote doesn't include any options yet. Call us and we'll send an updated one.</p>

      <div v-if="presented.length > 1" class="row step-row">
        <h2 class="step"><span>1</span>{{ approved ? 'Your choice' : 'Choose your option' }}</h2>
        <span class="spacer" />
        <button v-if="!approved && !expired && !declined && !superseded" class="btn ghost sm no-print" @click="walk">One at a time</button>
      </div>

      <div class="options" role="radiogroup" aria-label="Choose your option" data-testid="estimate-options" :class="[`n${Math.min(shownOptions.length, 5)}`, { single: shownOptions.length === 1 }]">
        <article
          v-for="o in shownOptions" :key="o.id"
          class="opt" :class="{ sel: o.id === selectedId, rec: o.recommended, dim: approved && o.id !== approved.optionId }"
        >
          <input
            v-if="choosing"
            class="opt-radio"
            type="radio"
            name="estimate-option"
            :value="o.id"
            :checked="o.id === selectedId"
            :aria-label="`${o.name}, ${money(o.total)}`"
            @change="choose(o.id)"
            @keydown.enter.prevent="choose(o.id)"
          >
          <div v-if="o.recommended && o.badge" class="ribbon">★ {{ o.badge }}</div>
          <span v-if="o.id === selectedId" class="chosen-check" aria-hidden="true"><UIcon name="i-lucide-check" class="size-5" /></span>
          <div v-if="o.tier" class="tier">{{ o.tier }}</div>
          <h3>{{ o.name }}</h3>
          <p v-if="o.tagline" class="tagline">{{ o.tagline }}</p>
          <div class="price tabular" data-testid="option-price"><sup>$</sup>{{ dollars(o.total) }}</div>
          <FinancingPreview :total="o.total" :months="financing?.months" :apr="financing?.apr" :apr-max="financing?.aprMax" />
          <div v-if="o.warranty" class="warranty"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Z" fill="currentColor" opacity=".18" /><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Zm-3 10 2 2 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>{{ o.warranty }}</div>
          <ul v-if="o.benefits.length" class="features">
            <li v-for="(f, i) in o.benefits" :key="i">
              <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="currentColor" opacity=".15" /><path d="M6 10.4l2.6 2.6L14 7.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              <span>{{ f }}</span>
            </li>
          </ul>
          <div v-if="!approved && showBreakdown(o.id)" class="items">
            <button type="button" class="items-toggle" @click.stop="openItems[o.id] = !openItems[o.id]">
              {{ openItems[o.id] ? 'Hide' : 'See' }} price breakdown <span :class="{ flip: openItems[o.id] }">⌄</span>
            </button>
            <table v-if="openItems[o.id]">
              <tr v-for="(it, i) in linePrices(o.id)" :key="i">
                <td>{{ it.name }}</td>
                <td v-if="it.price != null" class="tabular">{{ money(it.price) }}</td>
              </tr>
            </table>
          </div>
          <div v-if="!approved && !expired && !declined && !superseded" class="pick">
            <span class="radio" />{{ o.id === selectedId ? 'Your choice' : 'Choose this' }}
          </div>
          <div v-else-if="o.id === approved?.optionId" class="pick approved-pick"><UIcon name="i-lucide-circle-check" class="size-5" />Approved</div>
        </article>
      </div>

      <p v-if="financingNote" class="financing-note">{{ financingNote }}</p>

      <section v-if="addOns.length" class="addons" :class="{ locked: !!approved }">
        <h2 class="step"><span>{{ presented.length > 1 ? '2' : '1' }}</span>{{ approved ? 'Add-ons' : 'Add anything else?' }}</h2>
        <label v-for="a in addOns" :key="a.id" class="addon" :class="{ on: addOnSel[a.id], locked: !!approved }">
          <input v-model="addOnSel[a.id]" type="checkbox" :disabled="!!approved">
          <span class="box" aria-hidden="true"><UIcon name="i-lucide-check" class="size-4" /></span>
          <span class="addon-text">
            <strong>{{ a.name }}</strong>
            <span v-if="a.description">{{ a.description }}</span>
          </span>
          <span v-if="!approved && addonPrice(a.id) != null" class="addon-price tabular">+{{ money(addonPrice(a.id)!) }}</span>
        </label>
      </section>

      <section class="fine">
        <p v-if="q.b.terms">{{ q.b.terms }}</p>
        <p v-if="validUntil">Valid until {{ validUntil }}.</p>
        <p>Questions? Call <a :href="tel">{{ q.b.phone }}</a><template v-if="q.b.email"> or email <a :href="`mailto:${q.b.email}`">{{ q.b.email }}</a></template>.</p>
      </section>
    </main>

    <div v-if="view === 'all' && presented.length && !approved && !expired && !declined && !superseded" ref="barEl" class="bar no-print">
      <div class="wrap bar-inner">
        <div class="bar-text">
          <template v-if="selected">
            <div class="bar-label ellipsis">{{ selected.name }}<template v-if="addOnTotal"> + extras</template></div>
            <div class="bar-total tabular">{{ money(total) }}</div>
          </template>
          <div v-else class="bar-label">Pick an option</div>
        </div>
        <button v-if="mode === 'link'" class="btn bar-decline" @click="confirmingDecline = true">Decline</button>
        <a v-if="mode === 'link'" :href="tel" class="btn bar-call" aria-label="Call">
          <svg viewBox="0 0 24 24" width="20" height="20"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8Z" fill="currentColor" /></svg>
        </a>
        <button type="button" class="btn green bar-cta" :disabled="!selected" @click="showSign = true">{{ selected ? `Approve ${money(total)}` : 'Choose an option' }}</button>
      </div>
    </div>

    <div v-if="confirmingDecline" class="sheet-backdrop" @click.self="confirmingDecline = false">
      <div class="sheet" role="alertdialog" aria-labelledby="decline-h">
        <div class="grab" />
        <h2 id="decline-h">Decline this quote?</h2>
        <p>You won’t be able to approve this version afterward. You can contact {{ q.b.businessName }} for a new quote.</p>
        <p v-if="error" class="sign-err">{{ error }}</p>
        <button class="btn danger block" style="min-height:54px" :disabled="busy" @click="emit('decline')">{{ busy ? 'Saving…' : 'Decline quote' }}</button>
        <button class="btn block" style="margin-top:8px" :disabled="busy" @click="confirmingDecline = false">Keep quote</button>
      </div>
    </div>

    </div>

    <div v-if="showSign" class="sheet-backdrop" @click.self="backdropSign">
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sign-title">
        <div class="grab" />
        <div class="sheet-head"><h2 id="sign-title" ref="signTitle" tabindex="-1">Your agreement</h2><button class="btn ghost sm" @click="closeSign">Cancel</button></div>
        <div class="summary-box">
          <div class="row"><span>{{ selected?.tier }} · {{ selected?.name }}</span><span class="spacer" /><span class="tabular">{{ money(selected ? selected.total : 0) }}</span></div>
          <div v-for="a in addOns.filter(x => addOnSel[x.id])" :key="a.id" class="row"><span>{{ a.name }}</span><span class="spacer" /><span v-if="addonPrice(a.id) != null" class="tabular">{{ money(addonPrice(a.id)!) }}</span></div>
          <div class="row tot"><span>Total</span><span class="spacer" /><span class="tabular">{{ money(total) }}</span></div>
        </div>
        <label class="field" style="margin:16px 0 12px">
          <span>Your name</span>
          <input v-model="signedName" class="input" autocomplete="name" placeholder="Full name" :aria-invalid="nameHint ? 'true' : undefined" :aria-describedby="nameHint ? 'sign-name-hint' : undefined">
        </label>
        <p v-if="nameHint" id="sign-name-hint" class="sign-err" role="alert">{{ nameHint }}</p>
        <div class="row" style="margin-bottom:6px">
          <span id="sign-pad-label" style="font-size:13px;font-weight:600;color:var(--ink-2)">Sign here</span>
          <span class="spacer" />
          <button type="button" class="btn ghost sm" @click="clearPad">Clear</button>
        </div>
        <SignaturePad ref="pad" @change="onPadChange" @activate="onPadActivate" @drawn="onPadDrawn" />
        <button type="button" class="btn ghost typed-sig" @click="useTypedSignature">
          Use typed name as signature
        </button>
        <label class="consent">
          <input v-model="consented" type="checkbox">
          <span>{{ CONSENT_TEXT }} By approving, I authorize {{ q.b.businessName }} to complete the work above for {{ money(total) }}.</span>
        </label>
        <p v-if="error" class="sign-err">{{ error }}</p>
        <button class="btn green block" style="min-height:54px;margin-top:14px;font-size:17px" :disabled="!canConfirm" @click="confirm">
          {{ busy ? 'Saving…' : 'Approve & sign' }}
        </button>
      </div>
    </div>
    <div
      v-if="momentOpen && moment"
      class="moment"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-title"
      data-testid="approval-moment"
    >
      <div class="moment-inner">
        <div class="celebrate-mark">
          <CelebrationBurst />
          <CheckDraw />
        </div>
        <h2 id="approval-title" ref="momentTitle" tabindex="-1">{{ moment.title }}</h2>
        <p class="moment-signed">{{ moment.signed }}</p>
        <CustomerHandoff
          v-if="confirmation"
          compact
          :state="confirmation"
          :business-name="q.b.businessName"
          :phone="q.b.phone"
          :date="handoff?.scheduledDate"
          :in-person="mode === 'device'"
        />
        <p v-if="approved" class="sr-total tabular" data-testid="approval-total">{{ money(approved.total) }}</p>
        <div v-if="$slots['moment-actions']" class="moment-actions">
          <slot name="moment-actions" />
        </div>
        <button type="button" class="btn moment-done" @click="momentOpen = false">See your quote</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.doc { min-height: 100vh; background: var(--bg); }
.doc :deep(.btn), .doc .btn { min-height: 48px; }
.wrap { max-width: 1120px; margin: 0 auto; }

/* Hero: brand navy, with faint horizontal bands that read as garage door panels */
.hero {
  color: #fff;
  background:
    repeating-linear-gradient(180deg, transparent 0 46px, rgba(255, 255, 255, .035) 46px 48px),
    radial-gradient(900px 380px at 90% -20%, rgba(255, 255, 255, .16), transparent 65%),
    var(--brand-band, #1b3a5c);
  padding: calc(var(--safe-top) + 16px) 20px 30px;
}
.hero.compact { padding-bottom: 16px; }
.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.brand > div { min-width: 0; }
.logo-tile { flex: 0 0 auto; height: 48px; min-width: 48px; max-width: 132px; padding: 5px; border-radius: var(--qm-radius-md); background: #fff; display: grid; place-items: center; box-shadow: 0 1px 2px rgba(0, 0, 0, .18); }
.logo-tile img { max-height: 38px; max-width: 122px; object-fit: contain; display: block; }
.logo-tile.mono { width: 48px; color: var(--navy); font-weight: 800; font-size: 18px; letter-spacing: -.02em; }
.brand-name {
  font-weight: 700; font-size: var(--text-body);
  white-space: normal; overflow-wrap: anywhere;
  /* Prefer two lines over ellipsis so long company names stay readable. */
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}
.brand-sub { font-size: var(--qm-text-sm); opacity: .65; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.top > .row { flex: 0 0 auto; }
@media (max-width: 420px) {
  .hero { padding-left: 16px; padding-right: 16px; }
  /* Full-width brand row so the name is not squeezed beside quote meta + exit. */
  .top { flex-wrap: wrap; align-items: flex-start; gap: 10px 12px; }
  .brand { flex: 1 1 100%; }
  .top > .row { margin-left: auto; }
  .brand-name { font-size: var(--text-body); }
  .meta > div:last-child { display: none; }
}
.meta { text-align: right; font-size: var(--qm-text-sm); opacity: .8; }
.qnum { font-weight: 700; font-size: var(--text-md); }
.headline { margin-top: 34px; }
.eyebrow { font-size: var(--qm-text-xs); font-weight: 700; text-transform: uppercase; letter-spacing: .1em; opacity: .65; }
.eyebrow.dark { color: var(--ink-3); opacity: 1; }
.hero h1 { font-size: clamp(30px, 5.2vw, 46px); font-weight: 800; margin-top: 6px; letter-spacing: -.028em; line-height: 1.08; }
.addr { opacity: .7; margin-top: 6px; }
.valid-until { font-size: var(--qm-text-sm); color: rgba(255, 255, 255, .82); margin-top: 2px; }
.trust { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: var(--radius-full); background: rgba(255, 255, 255, .1); border: 1px solid rgba(255, 255, 255, .14); font-size: var(--qm-text-sm); font-weight: 600; }
.stars { color: var(--color-star); letter-spacing: 1px; }

/* ---------- Walkthrough ---------- */
/* Extra bottom space so card CTAs clear the fixed walk-nav (incl. safe-area). */
.walk { padding-bottom: calc(var(--safe-bottom) + 220px); }
.walk-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 20px 20px 4px; }
.see-all .short { display: none; }
.walk-count { font-size: var(--qm-text-2xl); font-weight: 800; letter-spacing: -.02em; margin-top: 2px; }
.slides { display: flex; max-width: 100%; overflow-x: auto; scroll-snap-type: x mandatory; scrollbar-width: none; overscroll-behavior-x: contain; }
.slides::-webkit-scrollbar { display: none; }
.slide { flex: 0 0 100%; max-width: 100%; min-width: 0; scroll-snap-align: center; scroll-snap-stop: always; padding: 26px 16px 8px; display: flex; justify-content: center; }
.big {
  position: relative; width: 100%; max-width: 720px; background: var(--color-surface); border-radius: var(--qm-radius-xl);
  border: 1px solid var(--line); box-shadow: var(--qm-shadow-lg); padding: 34px 30px 26px;
}
.big.rec { border-color: var(--color-warning-outline); box-shadow: 0 0 0 3px var(--gold-soft), var(--qm-shadow-lg); }
/* min-width: 0 + minmax(0, 1fr): never let a long option name or bullet
   widen the card past the screen. */
/* The 1fr detail row absorbs the carousel's equal-height stretch, so the
   take row stays content-height and the button never grows with the card. */
.big { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr auto; grid-template-areas: "main" "detail" "take"; min-width: 0; }
.slide { min-width: 0; }
.big-name, .big-tag, .big-features li, .opt h3, .tagline, .features li { overflow-wrap: anywhere; }
.take { white-space: normal; line-height: 1.25; padding: 10px 18px; text-align: center; }
.big-main { grid-area: main; min-width: 0; }
.big-detail { grid-area: detail; min-width: 0; }
.take { grid-area: take; align-self: end; }
/* iPad landscape / wide: price + CTA on the left, what's included on the right,
   so a whole option fits on one screen without scrolling mid-presentation. */
@media (min-width: 900px) {
  .big {
    max-width: 1040px; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
    grid-template-rows: 1fr auto; grid-template-areas: "main detail" "take detail";
    column-gap: 44px; padding: 40px 40px 34px;
  }
  .big-main { align-self: center; }
  .big-detail { align-self: center; border-left: 1px solid var(--line-2); padding-left: 40px; }
  .big-detail .big-features { border-top: 0; padding-top: 0; }
  .take { align-self: end; }
}
/* Short landscape screens (iPad with Safari bars, phones on their side) */
@media (min-width: 900px) and (max-height: 820px) {
  .slide { padding-top: 14px; }
  .big { padding: 28px 34px 26px; }
  .big-price { font-size: var(--text-display); margin: 16px 0 16px; }
  .big-features { gap: 10px; }
  .big-features li { font-size: var(--qm-text-lg); }
  .walk-head { padding-top: 12px; }
}
.big-name { font-size: clamp(32px, 5vw, 44px); font-weight: 800; letter-spacing: -.03em; margin-top: 6px; line-height: 1.05; }
.big-tag { font-size: var(--qm-text-xl); color: var(--ink-2); margin: 10px 0 0; line-height: 1.4; }
.big-price { font-size: clamp(56px, 9vw, 76px); font-weight: 800; letter-spacing: -.04em; color: var(--navy); line-height: 1; margin: 24px 0 8px; }
.big-main :deep(.financing-preview) { margin: 0 0 12px; color: var(--ink-2); }
.big-price sup { font-size: .42em; vertical-align: top; position: relative; top: .2em; margin-right: 3px; }
.big-features { list-style: none; padding: 20px 0 0; margin: 0 0 18px; display: grid; gap: 14px; border-top: 1px solid var(--line-2); }
.big-features li { display: flex; gap: 12px; align-items: flex-start; font-size: var(--qm-text-xl); line-height: 1.35; }
.big-features svg { flex: 0 0 24px; color: var(--green); }
.take { width: 100%; min-height: 58px; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); margin-top: 6px; background: var(--navy); border-color: var(--navy); color: var(--color-on-primary); }
.walk-nav {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 30; max-width: none;
  display: flex; align-items: center; gap: 12px; padding: 12px 16px calc(var(--safe-bottom) + 12px);
  background: color-mix(in srgb, var(--color-surface) 92%, transparent); backdrop-filter: saturate(180%) blur(18px); -webkit-backdrop-filter: saturate(180%) blur(18px);
  border-top: 1px solid var(--line);
}
.nav { min-height: 48px; min-width: 48px; border-radius: var(--qm-radius-lg); font-size: var(--qm-text-lg); }
.steps { flex: 1; display: flex; justify-content: center; gap: 0; min-width: 0; }
.steps button { width: 48px; height: 48px; padding: 0; border: 0; background: none; display: grid; place-items: center; }
.steps button::before { content: ""; width: 10px; height: 10px; border-radius: 5px; background: var(--color-outline); transition: all .2s; }
.steps button.on::before { width: 28px; background: var(--navy); }

/* ---------- Overview ---------- */
.body { padding: 26px 16px calc(var(--quote-bar-h, calc(var(--safe-bottom) + 130px)) + 28px); }
.expired-banner { margin: 0 0 20px; padding: 18px; border-radius: var(--qm-radius-lg); background: var(--gold-soft); color: var(--gold-ink); }
.expired-banner p { margin: 6px 0 12px; }
.declined-banner { margin: 0 0 20px; padding: 18px; border-radius: var(--qm-radius-lg); background: var(--red-soft); color: var(--red); }
.declined-banner p { margin: 6px 0 12px; }
.note { background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius); padding: 16px 18px; margin-bottom: 22px; line-height: 1.55; color: var(--ink-2); white-space: pre-line; }
.note-from { font-size: var(--qm-text-xs); font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); margin-bottom: 4px; white-space: normal; }
.step-row { margin: 4px 0 6px; }
.step { display: flex; align-items: center; gap: 10px; font-size: var(--qm-text-lg); font-weight: 800; margin: 4px 2px 6px; }
.step span { width: 26px; height: 26px; border-radius: 50%; background: var(--navy); color: var(--color-on-primary); font-size: var(--qm-text-sm); display: grid; place-items: center; }

.options { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-items: stretch; padding: 20px 0 8px; }
.options.single { grid-template-columns: minmax(0, 520px); justify-content: center; }
/* Side by side from tablet up. Phones stay one full-width card, recommended first. */
@media (min-width: 768px) {
  .options.n2 { grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 820px; margin: 0 auto; }
  .options.n3 { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
  .options.n4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .options.n4, .options.n5 { row-gap: 30px; }
}
@media (min-width: 1100px) {
  .options.n3 { gap: 18px; }
  .options.n4 { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
}
@media (min-width: 1280px) {
  .options.n3 { gap: 22px; }
  .options { padding-left: 8px; padding-right: 8px; }
}
/* iPad portrait: three cards across are tight, so reduce the type */
@media (min-width: 768px) and (max-width: 1099px) {
  .options.n3 .opt { padding: 24px 16px 16px; }
  .options.n3 .opt h3 { font-size: var(--qm-text-2xl); }
  .options.n3 .price { font-size: var(--text-display); }
  .options.n3 .features li { font-size: var(--text-md); }
}
@media (max-width: 767px) {
  .see-all .long { display: none; }
  .see-all .short { display: inline; }
  /* Phone walkthrough: tighter so most options fit without scrolling */
  .hero.compact { padding-top: calc(var(--safe-top) + 10px); padding-bottom: 10px; }
  .walk-head { padding: 12px 16px 0; }
  .walk-count { font-size: var(--qm-text-xl); }
  .slide { padding: 20px 12px calc(var(--safe-bottom) + 24px); }
  .big { padding: 24px 20px 18px; border-radius: var(--qm-radius-xl); }
  .big-name { font-size: var(--qm-text-3xl); }
  .big-tag { font-size: var(--text-body); margin-top: 6px; }
  .big-price { font-size: var(--text-display); margin: 16px 0 8px; }
  .big-w { font-size: var(--text-body); margin: 8px 0 14px; }
  .big-features { padding-top: 14px; gap: 10px; margin-bottom: 12px; }
  .big-features li { font-size: var(--text-body); }
  .big-features svg { width: 21px; height: 21px; flex-basis: 21px; }
  .take { min-height: 54px; font-size: var(--qm-text-lg); }
  .walk-nav { gap: 8px; padding-left: 12px; padding-right: 12px; }
  .nav { min-width: 48px; min-height: 48px; padding: 0 12px; }
}

.opt-radio {
  position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; margin: 0;
  opacity: 0; cursor: pointer;
}
.opt:focus-within { outline: 3px solid var(--blue); outline-offset: 3px; }
.opt {
  min-width: 0;
  position: relative; background: var(--color-surface); border-radius: var(--qm-radius-xl); padding: 26px 22px 20px;
  border: 1px solid var(--line); box-shadow: var(--qm-shadow); cursor: pointer;
  display: flex; flex-direction: column;
  transition: transform .2s ease, box-shadow .2s ease, background .2s ease, color .2s ease, opacity .2s;
}
.opt.dim { opacity: .4; }
/* The customer's current choice: inverted navy, lifted */
.opt.sel { background: linear-gradient(170deg, var(--navy) 0%, var(--navy-ink) 100%); color: var(--color-on-primary); border-color: transparent; box-shadow: var(--qm-shadow-lg); }
@media (min-width: 721px) { .opt.sel { transform: translateY(-6px); } }

.ribbon {
  position: absolute; top: -13px; left: 50%; transform: translateX(-50%);
  background: linear-gradient(135deg, var(--color-star), var(--gold)); color: #3d2600;
  font-size: var(--qm-text-xs); font-weight: 800; letter-spacing: .06em; text-transform: uppercase;
  padding: 6px 14px; border-radius: var(--radius-full); box-shadow: 0 6px 16px rgba(245, 158, 11, .4); white-space: nowrap;
}
.tier { font-size: var(--qm-text-xs); font-weight: 800; letter-spacing: .12em; text-transform: uppercase; color: var(--blue); }
.sel .tier { color: var(--color-inverse-primary); }
.opt h3 { font-size: var(--qm-text-2xl); font-weight: 800; margin-top: 4px; letter-spacing: -.02em; }
.tagline { color: var(--ink-2); margin: 6px 0 0; font-size: var(--text-body); line-height: 1.4; }
.sel .tagline { color: rgba(255, 255, 255, .75); }
.price { font-size: var(--text-display); font-weight: 800; letter-spacing: -.035em; margin: 18px 0 8px; color: var(--navy); line-height: 1; }
.opt :deep(.financing-preview) { margin: 0 0 12px; color: var(--ink-2); }
.sel :deep(.financing-preview) { color: rgba(255, 255, 255, .88); }
.price sup { font-size: var(--qm-text-2xl); vertical-align: top; position: relative; top: 4px; margin-right: 2px; font-weight: 700; }
.sel .price { color: var(--color-on-primary); }
.warranty {
  display: inline-flex; align-items: center; gap: 7px; align-self: flex-start;
  margin: 8px 0 14px; padding: 6px 12px 6px 9px; border-radius: var(--qm-radius-md);
  background: var(--green-soft); color: var(--color-success); font-size: var(--text-md); font-weight: 700;
}
.sel .warranty { background: rgba(94, 234, 212, .14); color: var(--color-success-on-dark); }
.big-w { font-size: var(--qm-text-lg); padding: 8px 14px 8px 11px; margin: 8px 0 20px; }
.financing-note {
  margin: 12px 0 0; color: var(--ink-2);
  font-size: var(--text-md); line-height: 1.45;
}
.walk .financing-note { padding: 0 20px 24px; }
@media (max-width: 767px) {
  .walk .financing-note { padding-left: 16px; padding-right: 16px; }
}
.features { list-style: none; padding: 16px 0 0; margin: 0 0 14px; display: grid; gap: 10px; flex: 1; border-top: 1px solid var(--line-2); align-content: start; }
.sel .features { border-top-color: rgba(255, 255, 255, .12); }
.features li { display: flex; gap: 10px; align-items: flex-start; font-size: var(--text-body); line-height: 1.38; }
.features svg { flex: 0 0 20px; color: var(--green); }
.sel .features svg { color: var(--color-success-on-dark); }

.items { position: relative; z-index: 2; margin-bottom: 12px; }
.items-toggle { background: none; border: 0; padding: 8px 0; min-height: 48px; color: var(--blue); font-weight: 600; font-size: var(--text-md); }
.sel .items-toggle { color: var(--color-inverse-primary); }
.items-toggle span { display: inline-block; transition: transform .2s; }
.items-toggle .flip { transform: rotate(180deg); }
.items table { width: 100%; border-collapse: collapse; font-size: var(--text-md); }
.items td { padding: 6px 0; color: var(--ink-2); vertical-align: top; border-top: 1px solid var(--line-2); }
.sel .items td { color: rgba(255, 255, 255, .8); border-top-color: rgba(255, 255, 255, .1); }
.items td:last-child { text-align: right; padding-left: 10px; white-space: nowrap; }
.x { opacity: .6; }

.chosen-check {
  position: absolute; top: 16px; right: 16px; width: 28px; height: 28px; border-radius: 50%;
  display: grid; place-items: center; background: var(--green); color: #fff;
}
.opt.sel .chosen-check { background: var(--gold); color: #3d2600; }
.opt.rec:not(.sel) { border-color: var(--color-warning-outline); box-shadow: 0 0 0 2px var(--gold-soft), var(--qm-shadow); }
.pick {
  display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 48px; margin-top: auto; border-radius: var(--qm-radius-lg);
  background: var(--bg); font-weight: 700; color: var(--ink-2); transition: background .15s, color .15s;
}
.radio { width: 20px; height: 20px; border-radius: 50%; border: 2px solid currentColor; opacity: .6; transition: all .15s; }
.opt.sel .pick { background: var(--gold); color: var(--color-on-warning-container); }
.opt.sel .radio { opacity: 1; background: var(--color-surface); border-color: var(--color-on-primary); box-shadow: inset 0 0 0 5px var(--color-on-warning-container); }
.opt.sel .pick.approved-pick, .pick.approved-pick { background: var(--green); color: var(--color-on-primary); }
.bar-cta:disabled { opacity: .55; }

/* Extras */
.addons { margin-top: 34px; }
.addons .step { margin-bottom: 14px; }
.addon {
  display: flex; align-items: center; gap: 14px; min-height: 48px; background: var(--color-surface); border-radius: var(--qm-radius-lg); padding: 12px 16px;
  border: 1px solid var(--line); margin-bottom: 10px; cursor: pointer; transition: border-color .15s, box-shadow .15s;
}
.addon.locked { cursor: default; opacity: .78; pointer-events: none; }
.addon.on { border-color: var(--blue); box-shadow: 0 0 0 1px var(--blue); }
.addon.locked.on { border-color: var(--line); box-shadow: none; }
.addon input { position: absolute; opacity: 0; pointer-events: none; }
.box { flex: 0 0 26px; height: 26px; border-radius: 8px; border: 2px solid var(--ink-2); color: transparent; display: grid; place-items: center; font-weight: 900; font-size: var(--text-body); transition: all .15s; }
.addon.on .box { background: var(--navy); border-color: var(--navy); color: var(--color-on-primary); }
.addon-text { flex: 1; display: grid; gap: 2px; font-size: var(--text-body); }
.addon-text span { font-size: var(--text-md); color: var(--ink-3); }
.addon-price { font-weight: 700; color: var(--navy); }

.fine { margin-top: 34px; color: var(--ink-2); font-size: var(--qm-text-sm); line-height: 1.6; text-align: center; max-width: 560px; margin-left: auto; margin-right: auto; }
.fine p { margin: 4px 0; }
.fine a { color: var(--blue); font-weight: 600; }

.approved-banner { display: flex; gap: 14px; align-items: flex-start; background: var(--color-surface); border-radius: var(--qm-radius); border: 1px solid var(--line); padding: 16px 18px; margin-bottom: 22px; border-left: 5px solid var(--green); }
.approved-body { flex: 1; min-width: 0; display: grid; gap: 12px; }
.tick { flex: 0 0 38px; height: 38px; border-radius: 50%; background: var(--green); color: var(--color-on-primary); display: grid; place-items: center; font-weight: 900; }

/* Sticky bar */
.bar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 30;
  padding: 12px 16px calc(var(--safe-bottom) + 12px);
  background: var(--color-surface);
  border-top: 1px solid var(--line);
}
.bar-inner { display: flex; align-items: center; gap: 10px; }
.bar-text { flex: 1; min-width: 0; }
.bar-label { font-size: var(--qm-text-sm); color: var(--ink-3); font-weight: 600; }
.bar-total { font-size: var(--qm-text-2xl); font-weight: 800; letter-spacing: -.02em; color: var(--navy); }
.bar-cta { min-height: 54px; padding: 0 24px; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); }
.bar-call { min-height: 54px; width: 54px; padding: 0; border-radius: var(--qm-radius-lg); color: var(--navy); }
.bar-decline { min-height: 54px; color: var(--red); }
@media (max-width: 560px) { .bar-call { display: none; } }
@media (max-width: 420px) {
  .bar { padding-left: 12px; padding-right: 12px; }
  .bar-inner { gap: 8px; }
  .bar-total { display: none; }
  .bar-cta { padding: 0 10px; min-width: 0; font-size: var(--qm-text-md); }
  .bar-decline { padding: 0 8px; }
  .bar-label { white-space: nowrap; font-size: 13px; }
  /* Keep terms in normal flow above the action row so they never sit under Decline / Choose an option. */
  .fine { margin-bottom: 8px; }
}

.typed-sig { width: 100%; margin-top: 10px; min-height: 44px; justify-content: center; }
.consent { display: flex; gap: 12px; align-items: flex-start; min-height: 48px; margin-top: 14px; font-size: var(--qm-text-sm); line-height: 1.45; color: var(--ink-2); cursor: pointer; }
.consent input { flex: 0 0 24px; width: 24px; height: 24px; margin: 1px 0 0; accent-color: var(--green); }
.sign-err { margin: 12px 0 0; padding: 10px 12px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; font-size: var(--text-md); }
.summary-box { background: var(--bg); border-radius: var(--qm-radius-lg); padding: 12px 14px; display: grid; gap: 6px; font-size: var(--text-body); }
.summary-box .tot { border-top: 1px solid var(--line); padding-top: 8px; margin-top: 2px; font-weight: 800; font-size: var(--qm-text-lg); }

.moment {
  position: fixed; inset: 0; z-index: 70; overflow-y: auto; overscroll-behavior: contain;
  padding: calc(var(--safe-top) + 24px) 24px calc(var(--safe-bottom) + 24px);
  background: var(--bg); color: var(--ink);
}
.moment-inner {
  box-sizing: border-box; width: 100%; max-width: 520px; margin: 0 auto;
  min-height: calc(100dvh - var(--safe-top) - var(--safe-bottom) - 48px);
  display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;
}
.celebrate-mark { position: relative; display: grid; place-items: center; }
.moment h2 { margin: 16px 0 0; font-size: clamp(32px, 8vw, 44px); font-weight: 800; letter-spacing: -.03em; line-height: 1.05; }
.moment h2:focus { outline: 3px solid var(--blue); outline-offset: 4px; }
.moment-signed { margin: 6px 0 0; font-size: var(--text-body); color: var(--ink-2); }
.sr-total { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.moment-actions { width: min(100%, 320px); margin-top: 22px; }
/* Schedule job is the action. See your quote stays, quieter, so it does not compete. */
.moment-actions + .moment-done {
  margin-top: 4px; min-width: 0; background: transparent; border-color: transparent;
  color: var(--ink-2); box-shadow: none; font-size: var(--text-body);
}
.moment-done { min-height: 48px; min-width: 180px; margin-top: 28px; padding: 0 22px; border-radius: var(--qm-radius-lg); background: var(--navy); border-color: var(--navy); color: var(--color-on-primary); font-size: var(--qm-text-lg); }

html.dark .opt.sel {
  background: var(--color-surface-container); color: var(--ink); border-color: var(--color-success);
  box-shadow: inset 0 0 0 2px var(--color-success);
}
html.dark .opt.sel .tier { color: var(--color-success); }
html.dark .opt.sel .tagline { color: var(--ink-2); }
html.dark .opt.sel .price,
html.dark .price,
html.dark .big-price,
html.dark .bar-total,
html.dark .addon-price { color: var(--ink); }
html.dark .opt.sel .features { border-top-color: var(--line); }
html.dark .opt.sel .features svg { color: var(--color-success); }
html.dark .opt.sel .warranty { background: transparent; color: var(--color-success); box-shadow: inset 0 0 0 1px var(--color-outline); }
html.dark .opt.sel :deep(.financing-preview) { color: var(--ink-2); }
html.dark .opt.sel .pick { background: var(--color-success); color: var(--color-on-success); }
html.dark .opt.sel .chosen-check { background: var(--color-success); color: var(--color-on-success); }
html.dark .moment h2 { color: var(--ink); }

@media print {
  .hero { padding-bottom: 22px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .options { display: grid !important; grid-template-columns: repeat(3, 1fr) !important; }
  .opt { box-shadow: none; break-inside: avoid; transform: none !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .pick { display: none; }
}
</style>
