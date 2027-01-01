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
// Visual rules: hairline spec cards, recommended elevation, and a graphite
// transaction dock. The customer's current choice stays on a light surface.
import type { SharedQuote } from '~/utils/types'
import { money } from '~/utils/helpers'
import { financingFromQuote, formatFinancingNote, normalizeFinancingApplicationUrl, showFinancingApplyCta } from '~/utils/financing'
import { expiryLabel } from '~/utils/expiry'
import { CONSENT_TEXT } from '~/utils/esign'
import { approvalMoment, customerLinePrices, presentOptions, showsAddonPrice, showsLineBreakdown, startingOptionId, type DepositFact } from '~/utils/estimatePresent'
import { customerConfirmation, type PublicHandoff } from '~/utils/customerHandoff'
import { callUrl } from '~/utils/phone'
import { formatCompanyStamp } from '../../shared/utils/companyTime'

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
  /** Company time zone for the approval stamp. Missing = America/Chicago. */
  timeZone?: string | null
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
const financingApplyUrl = computed(() => financing.value
  ? normalizeFinancingApplicationUrl(q.value.financingApplicationUrl)
  : '')
const financingApplyTotals = computed(() => presented.value.map((o) => o.total))
const showFinancingApply = computed(() => showFinancingApplyCta({
  href: financingApplyUrl.value,
  totals: financingApplyTotals.value,
}))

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
const selectedAddOnCount = computed(() => addOns.value.filter((a) => addOnSel[a.id]).length)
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
let slideScrollLock = false
let slideScrollTimer: ReturnType<typeof setTimeout> | undefined
const walkNav = ref<HTMLElement>()
/** Dots stay tappable through 5 options when they fit. Six or more, or a tight phone bar, uses 1 / N. */
const walkDotsFit = ref(true)
const showWalkDots = computed(() => presented.value.length <= 5 && walkDotsFit.value)
function fitWalkNav() {
  const nav = walkNav.value
  if (!nav || presented.value.length <= 1) {
    walkDotsFit.value = presented.value.length <= 5
    return
  }
  if (presented.value.length > 5) {
    walkDotsFit.value = false
    return
  }
  const back = nav.querySelector<HTMLElement>('.walk-back')
  const next = nav.querySelector<HTMLElement>('.walk-next')
  if (!back || !next) return
  const styles = getComputedStyle(nav)
  const pad = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight)
  const gap = parseFloat(styles.columnGap || styles.gap) || 12
  const available = nav.clientWidth - pad - back.offsetWidth - next.offsetWidth - gap * 2
  walkDotsFit.value = presented.value.length * 48 <= available + 0.5
}

function unlockSlideScroll() {
  slideScrollLock = false
  if (slideScrollTimer) clearTimeout(slideScrollTimer)
  slideScrollTimer = undefined
}
function goSlide(i: number) {
  slide.value = Math.max(0, Math.min(presented.value.length - 1, i))
  const el = slides.value
  if (!el) return
  // Smooth scrolling fires intermediate scroll events. Ignore those so a Next
  // tap cannot snap the walkthrough back to the option it just left.
  slideScrollLock = true
  if (slideScrollTimer) clearTimeout(slideScrollTimer)
  el.scrollTo({ left: el.clientWidth * slide.value, behavior: 'smooth' })
  slideScrollTimer = setTimeout(unlockSlideScroll, 450)
}
function onSlideScroll() {
  const el = slides.value
  if (!el || !el.clientWidth) return
  if (slideScrollLock) {
    const target = el.clientWidth * slide.value
    if (Math.abs(el.scrollLeft - target) <= 2) unlockSlideScroll()
    return
  }
  slide.value = Math.round(el.scrollLeft / el.clientWidth)
}
// Rotating the iPad changes the slide width; keep the same option on screen.
function onResize() {
  if (view.value === 'walk' && slides.value) slides.value.scrollLeft = slides.value.clientWidth * slide.value
  fitWalkNav()
}
onMounted(() => {
  addEventListener('resize', onResize)
  nextTick(fitWalkNav)
})
watch([view, presented, slide], () => nextTick(fitWalkNav))
onBeforeUnmount(() => {
  unlockSlideScroll()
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
            <div v-if="view === 'all'" class="brand-sub">{{ q.b.website }}<template v-if="q.b.license"> · Lic. {{ q.b.license }}</template></div>
          </div>
        </div>
        <div v-if="view === 'walk' && presented.length > 1 && choosing" class="mode-switch" role="group" aria-label="Quote view">
          <button type="button" class="on" aria-pressed="true" @click="walk">One at a time</button>
          <button type="button" aria-pressed="false" @click="showAll">Compare all</button>
        </div>
        <div v-else class="row" style="gap:12px">
          <div class="meta">
            <div class="qnum tabular">Quote #{{ q.n }}</div>
            <div v-if="issued">{{ issued }}</div>
            <div v-if="validUntil" class="valid-until">Valid until {{ validUntil }}</div>
          </div>
          <slot name="corner" />
        </div>
        <div v-if="view === 'walk' && presented.length > 1 && choosing" class="walk-corner">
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
        <div class="walk-count">Option {{ slide + 1 }} of {{ presented.length }}</div>
      </div>

      <div ref="slides" class="slides" @scroll.passive="onSlideScroll">
        <div v-for="o in presented" :key="o.id" class="slide">
          <article class="big" :class="{ rec: o.recommended }" :data-testid="o.recommended ? 'recommended-card' : undefined">
            <div class="spec-strip">
              <div v-if="o.tier" class="tier">{{ o.tier }}</div>
              <span v-if="o.recommended" class="rec-pill">{{ o.badge || 'Recommended' }}</span>
            </div>
            <div class="big-main">
            <h2 class="big-name">{{ o.name }}</h2>
            <p v-if="o.tagline" class="big-tag">{{ o.tagline }}</p>
            <div class="big-price tabular"><sup>$</sup>{{ dollars(o.total) }}</div>
            <FinancingPreview :total="o.total" :months="financing?.months" :apr="financing?.apr" :apr-max="financing?.aprMax" />
            <div v-if="o.warranty" class="warranty big-w"><UIcon name="i-lucide-shield-check" class="size-5 warranty-icon" />{{ o.warranty }}</div>
            </div>
            <div class="big-detail">
            <ul v-if="o.benefits.length" class="big-features">
              <li v-for="(f, k) in o.benefits" :key="k">
                <UIcon name="i-lucide-check" class="feat-check" />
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
      <div v-if="showFinancingApply" class="wrap financing-apply-row">
        <FinancingApplyCta :href="financingApplyUrl" :totals="financingApplyTotals" />
      </div>

      <div ref="walkNav" class="wrap walk-nav no-print" data-testid="walk-nav">
        <button class="btn nav walk-back" data-testid="walk-back" :disabled="slide === 0" @click="goSlide(slide - 1)"><UIcon name="i-lucide-chevron-left" class="size-5" />Back</button>
        <div class="steps" data-testid="walk-indicator">
          <template v-if="showWalkDots">
            <button v-for="(o, i) in presented" :key="o.id" :class="{ on: i === slide }" :aria-label="o.name" @click="goSlide(i)" />
          </template>
          <div v-else class="walk-index tabular" aria-live="polite">{{ slide + 1 }} / {{ presented.length }}</div>
        </div>
        <button class="btn primary nav walk-next" data-testid="walk-next" @click="slide < presented.length - 1 ? goSlide(slide + 1) : showAll()">
          <template v-if="slide < presented.length - 1">Next<UIcon name="i-lucide-chevron-right" class="size-5" /></template>
          <template v-else>Compare all</template>
        </button>
      </div>
    </section>

    <!-- ================= OVERVIEW: all options side by side ================= -->
    <main v-else class="wrap body">
      <div v-if="approved && !momentOpen" ref="approvedBanner" class="approved-banner" tabindex="-1">
        <div class="approved-head">
          <div class="tick"><UIcon name="i-lucide-check" class="size-5" /></div>
          <div class="approved-copy">
            <strong>Approved by {{ approved.signedName }}</strong>
            <div class="muted">{{ formatCompanyStamp(approved.at, timeZone) }}</div>
          </div>
        </div>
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
        <div v-if="!approved && !expired && !declined && !superseded" class="mode-switch no-print" role="group" aria-label="Quote view">
          <button type="button" aria-pressed="false" @click="walk">One at a time</button>
          <button type="button" class="on" aria-pressed="true">Compare all</button>
        </div>
      </div>

      <div class="options" role="radiogroup" aria-label="Choose your option" data-testid="estimate-options" :class="[`n${Math.min(shownOptions.length, 5)}`, { single: shownOptions.length === 1, approved: !!approved }]">
        <article
          v-for="o in shownOptions" :key="o.id"
          class="opt" :class="{ sel: o.id === selectedId, rec: o.recommended, dim: approved && o.id !== approved.optionId }"
          :data-testid="o.recommended ? 'recommended-card' : undefined"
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
          <div class="spec-strip">
            <div v-if="o.tier" class="tier">{{ o.tier }}</div>
            <span v-if="o.recommended" class="rec-pill">{{ o.badge || 'Recommended' }}</span>
          </div>
          <span v-if="o.id === selectedId" class="chosen-check" aria-hidden="true"><UIcon name="i-lucide-check" class="size-5" /></span>
          <h3>{{ o.name }}</h3>
          <p v-if="o.tagline" class="tagline">{{ o.tagline }}</p>
          <div class="price tabular" data-testid="option-price"><sup>$</sup>{{ dollars(o.total) }}</div>
          <FinancingPreview :total="o.total" :months="financing?.months" :apr="financing?.apr" :apr-max="financing?.aprMax" />
          <div v-if="o.warranty" class="warranty"><UIcon name="i-lucide-shield-check" class="size-4 warranty-icon" />{{ o.warranty }}</div>
          <ul v-if="o.benefits.length" class="features">
            <li v-for="(f, i) in o.benefits" :key="i">
              <UIcon name="i-lucide-check" class="feat-check" />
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
      <div v-if="showFinancingApply" class="financing-apply-row">
        <FinancingApplyCta :href="financingApplyUrl" :totals="financingApplyTotals" />
      </div>

      <section v-if="addOns.length" class="addons" :class="{ locked: !!approved }">
        <h2 class="step"><span>{{ presented.length > 1 ? '2' : '1' }}</span>{{ approved ? 'Add-ons' : 'Add anything else?' }}</h2>
        <div class="addon-list">
        <label v-for="a in addOns" :key="a.id" class="addon" :class="{ on: addOnSel[a.id], locked: !!approved }">
          <input v-model="addOnSel[a.id]" type="checkbox" :disabled="!!approved">
          <span class="box" aria-hidden="true"><UIcon name="i-lucide-check" class="size-4" /></span>
          <span class="addon-text">
            <strong>{{ a.name }}</strong>
            <span v-if="a.description">{{ a.description }}</span>
          </span>
          <span v-if="!approved && addonPrice(a.id) != null" class="addon-price tabular">+{{ money(addonPrice(a.id)!) }}</span>
        </label>
        </div>
      </section>

      <section class="fine">
        <p v-if="q.b.terms">{{ q.b.terms }}</p>
        <p v-if="validUntil">Valid until {{ validUntil }}.</p>
        <p>Questions? Call <a :href="tel">{{ q.b.phone }}</a><template v-if="q.b.email"> or email <a :href="`mailto:${q.b.email}`">{{ q.b.email }}</a></template>.</p>
      </section>
    </main>

    <div v-if="view === 'all' && presented.length && !approved && !expired && !declined && !superseded" ref="barEl" class="bar no-print" data-testid="transaction-dock">
      <div class="wrap bar-inner">
        <div class="bar-text">
          <template v-if="selected">
            <div class="bar-kicker">SELECTED · {{ (selected.tier || selected.name).toUpperCase() }}</div>
            <div class="bar-label ellipsis bar-option-name">{{ selected.name }}<template v-if="addOnTotal"> + extras</template></div>
            <div class="bar-total tabular">{{ money(total) }}</div>
            <div class="bar-meta">
              <FinancingPreview class="bar-fin-full" :total="total" :months="financing?.months" :apr="financing?.apr" :apr-max="financing?.aprMax" />
              <FinancingPreview class="bar-fin-compact" compact :total="total" :months="financing?.months" :apr="financing?.apr" :apr-max="financing?.aprMax" />
              <span v-if="selectedAddOnCount" class="bar-addons">+ {{ selectedAddOnCount }} add-on{{ selectedAddOnCount === 1 ? '' : 's' }}</span>
            </div>
          </template>
          <div v-else class="bar-label">Pick an option</div>
        </div>
        <div class="bar-actions">
        <button v-if="mode === 'link'" class="btn bar-decline" @click="confirmingDecline = true">Decline</button>
        <a v-if="mode === 'link'" :href="tel" class="btn bar-call" aria-label="Call">
          <svg viewBox="0 0 24 24" width="20" height="20"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8Z" fill="currentColor" /></svg>
        </a>
        <button type="button" class="btn bar-cta" :disabled="!selected" @click="showSign = true">{{ selected ? 'Approve & Sign →' : 'Choose an option' }}</button>
        </div>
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
          <div class="summary-strip tabular">{{ selected?.tier || selected?.name }} · {{ money(total) }}<template v-if="selectedAddOnCount"> · {{ selectedAddOnCount }} add-on{{ selectedAddOnCount === 1 ? '' : 's' }}</template></div>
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
          <button type="button" class="btn ghost sm sign-ctrl" @click="clearPad">Clear</button>
        </div>
        <SignaturePad ref="pad" @change="onPadChange" @activate="onPadActivate" @drawn="onPadDrawn" />
        <button type="button" class="btn ghost typed-sig sign-ctrl" @click="useTypedSignature">
          Type signature
        </button>
        <label class="consent">
          <input v-model="consented" type="checkbox">
          <span>{{ CONSENT_TEXT }} By approving, I authorize {{ q.b.businessName }} to complete the work above for {{ money(total) }}.</span>
        </label>
        <p v-if="error" class="sign-err">{{ error }}</p>
        <button class="btn green block confirm-approval" :disabled="!canConfirm" @click="confirm">
          {{ busy ? 'Saving…' : 'Confirm Approval' }}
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
.doc {
  min-height: 100vh; background: var(--sf-canvas, var(--bg)); color: var(--sf-ink, var(--ink));
  /* Present Mode color roles. Light: brand navy fill. Dark: saturated 600
     shade with a white label, so CTAs stay vivid instead of navy-400 dust. */
  --present-cta: var(--brand-band, var(--ui-color-primary-900, #1b3a5c));
  --present-cta-ink: #ffffff;
  --present-accent: var(--present-cta);
  --present-accent-soft: color-mix(in srgb, var(--present-cta) 12%, var(--sf-surface, #fff));
  --present-trust: var(--md-sys-color-on-success-container, #075c3e);
  --present-trust-soft: var(--color-success-container, #e6f6ef);
  --present-trust-ink: var(--md-sys-color-on-success-container, #075c3e);
}
:global(html.dark .doc) {
  --present-cta: var(--ui-color-primary-600, #326dad);
  --present-cta-ink: #ffffff;
  --present-accent: var(--ui-color-primary-300, #aac3e1);
  --present-accent-soft: color-mix(in srgb, var(--present-cta) 22%, var(--sf-surface, #111827));
  --present-trust: var(--color-success, #00d492);
  --present-trust-soft: var(--color-success-container, #002c22);
  --present-trust-ink: var(--md-sys-color-on-success-container, #a4f4cf);
}
:global(html:has(.doc .bar)) { scroll-padding-bottom: calc(var(--quote-bar-h, 168px) + 12px); }
.doc :deep(.btn), .doc .btn { min-height: 48px; }
.wrap { max-width: 1120px; margin: 0 auto; }

.hero {
  color: var(--sf-ink, var(--ink));
  background: var(--sf-surface, var(--color-surface));
  padding: calc(var(--safe-top) + 16px) 20px 20px;
  border-bottom: 1px solid var(--sf-border, var(--line));
}
.hero.compact {
  min-height: 56px;
  padding: calc(var(--safe-top) + 6px) 16px 6px;
}
.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.hero:not(.compact) .top { padding-bottom: 4px; }
.brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.brand > div { min-width: 0; }
.logo-tile {
  flex: 0 0 auto; width: 44px; height: 44px; min-width: 44px; max-width: 44px; padding: 4px;
  border-radius: 8px; background: var(--sf-surface, #fff);
  display: grid; place-items: center;
  box-shadow: 0 0 0 1px var(--sf-border, var(--line));
}
.hero:not(.compact) .logo-tile { width: 48px; height: 48px; min-width: 48px; max-width: 132px; }
.logo-tile img { max-height: 36px; max-width: 122px; object-fit: contain; display: block; }
.logo-tile.mono { color: var(--navy); font-weight: 800; font-size: 16px; letter-spacing: -.02em; }
.brand-name {
  font-weight: 600; font-size: 16px;
  white-space: normal; overflow-wrap: anywhere;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}
.hero.compact .brand-name { -webkit-line-clamp: 1; font-size: 15px; }
.brand-sub { font-size: 13px; color: var(--sf-ink-2, var(--ink-2)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.top > .row { flex: 0 0 auto; align-items: flex-start; gap: 12px; }
.walk-corner { flex: 0 0 auto; }
.meta { text-align: right; font-size: 13px; color: var(--sf-ink-2, var(--ink-2)); }
.qnum { font-weight: 700; font-size: 14px; color: var(--sf-ink, var(--ink)); font-variant-numeric: tabular-nums; }
.valid-until { font-size: 13px; color: var(--sf-ink-2, var(--ink-2)); margin-top: 2px; }
.headline { margin-top: 24px; padding-top: 18px; border-top: 1px solid var(--sf-border, var(--line)); }
.eyebrow {
  font-size: 11px; font-weight: 600; text-transform: uppercase;
  letter-spacing: var(--tracking-caps, .08em); color: var(--sf-ink-3, var(--ink-3));
}
.hero h1 {
  font-size: clamp(1.75rem, 4vw, 2rem); font-weight: 700; margin-top: 6px;
  letter-spacing: var(--tracking-display, -.03em); line-height: 1.15; text-wrap: balance;
}
.addr { color: var(--sf-ink-2, var(--ink-2)); margin-top: 6px; }
.trust { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.pill {
  display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 4px 12px;
  border-radius: 999px; background: transparent;
  border: 1px solid var(--sf-border, var(--line));
  font-size: 13px; font-weight: 600; color: var(--sf-ink-2, var(--ink-2));
}
.stars { color: var(--color-star); letter-spacing: 1px; }

.mode-switch {
  display: inline-flex; align-items: stretch; gap: 0; padding: 3px;
  border-radius: 12px; background: var(--sf-surface-2, var(--bg));
  box-shadow: 0 0 0 1px var(--sf-border, var(--line));
}
.mode-switch button {
  min-height: 48px; min-width: 48px; padding: 0 12px; border: 0; border-radius: 10px;
  background: transparent; color: var(--sf-ink-2, var(--ink-2));
  font-size: 13px; font-weight: 600; white-space: nowrap;
}
.mode-switch button.on {
  background: var(--sf-surface, #fff); color: var(--sf-ink, var(--ink));
  box-shadow: var(--sf-panel-edge);
}

@media (max-width: 420px) {
  .hero { padding-left: 16px; padding-right: 16px; }
  .hero:not(.compact) .top { flex-wrap: wrap; align-items: flex-start; gap: 10px 12px; }
  .hero:not(.compact) .brand { flex: 1 1 100%; }
  .hero:not(.compact) .top > .row { margin-left: auto; }
  .hero.compact .top {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center;
  }
  .hero.compact .brand { min-width: 0; order: 1; }
  .hero.compact .walk-corner { order: 2; }
  .hero.compact .brand-name { max-width: none; -webkit-line-clamp: 2; }
  .hero.compact .mode-switch { order: 3; grid-column: 1 / -1; width: 100%; }
  .hero.compact .mode-switch button { flex: 1; }
}

.walk { padding-bottom: calc(var(--safe-bottom) + 220px); }
.walk-head { padding: 12px 20px 0; }
.walk-count {
  font-size: 11px; font-weight: 600; letter-spacing: var(--tracking-caps, .08em);
  text-transform: uppercase; color: var(--present-accent, var(--sf-ink-3, var(--ink-3)));
}
.slides { display: flex; max-width: 100%; overflow-x: auto; scroll-snap-type: x mandatory; scrollbar-width: none; overscroll-behavior-x: contain; }
.slides::-webkit-scrollbar { display: none; }
.slide { flex: 0 0 100%; max-width: 100%; min-width: 0; scroll-snap-align: center; scroll-snap-stop: always; padding: 16px 16px 8px; display: flex; justify-content: center; }

.spec-strip {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  min-height: 36px; margin: -1px -1px 0; padding: 0 16px;
  border-radius: 16px 16px 0 0;
}
.rec .spec-strip { background: var(--present-accent-soft); }
.tier {
  font-size: 11px; font-weight: 700; letter-spacing: var(--tracking-caps, .08em);
  text-transform: uppercase; color: var(--present-accent, var(--sf-ink-2, var(--ink-2)));
}
.rec-pill {
  display: inline-flex; align-items: center; min-height: 24px; padding: 0 10px;
  border-radius: 999px; background: var(--present-cta); color: var(--present-cta-ink, #fff);
  font-size: 11px; font-weight: 700; letter-spacing: var(--tracking-caps, .08em);
}

.big {
  position: relative; width: 100%; max-width: 720px; background: var(--sf-surface, var(--color-surface));
  border-radius: 16px; box-shadow: var(--sf-panel-edge); padding: 0 0 18px;
  display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto 1fr auto;
  grid-template-areas: "strip" "main" "detail" "take"; min-width: 0; overflow: hidden;
}
.big .spec-strip { grid-area: strip; }
.big.rec {
  background: var(--present-accent-soft);
  box-shadow: 0 0 0 2px var(--present-accent), 0 12px 28px -8px color-mix(in srgb, var(--present-cta) 38%, transparent);
}
.big-name, .big-tag, .big-features li, .opt h3, .tagline, .features li { overflow-wrap: anywhere; }
.take { white-space: normal; line-height: 1.25; padding: 10px 18px; text-align: center; }
.big-main { grid-area: main; min-width: 0; padding: 16px 22px 0; }
.big-detail { grid-area: detail; min-width: 0; padding: 0 22px; }
.take { grid-area: take; align-self: end; margin: 8px 22px 0; }
@media (min-width: 900px) {
  .big {
    max-width: 1040px; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
    grid-template-rows: auto 1fr auto; grid-template-areas: "strip strip" "main detail" "take detail";
    column-gap: 28px;
  }
  .big-main { align-self: center; }
  .big-detail { align-self: center; border-left: 1px solid var(--sf-border, var(--line)); padding: 16px 28px 16px 28px; }
  .big-detail .big-features { border-top: 0; padding-top: 0; }
}
@media (min-width: 900px) and (max-height: 820px) {
  .slide { padding-top: 10px; }
  .big-price { margin: 10px 0 8px; }
  .big-features { gap: 10px; }
  .walk-head { padding-top: 8px; }
}
.big-name { font-size: clamp(1.25rem, 3vw, 1.5rem); font-weight: 700; letter-spacing: var(--tracking-display, -.03em); margin-top: 0; line-height: 1.2; text-wrap: balance; }
.big-tag { font-size: 14px; color: var(--sf-ink-2, var(--ink-2)); margin: 6px 0 0; line-height: 1.4; }
.big-price {
  font-size: var(--text-price-hero); font-weight: 700; letter-spacing: var(--tracking-display, -.03em);
  color: var(--sf-ink, var(--ink)); line-height: 1; margin: 14px 0 6px; font-variant-numeric: tabular-nums;
}
.big-main :deep(.financing-preview) { margin: 0 0 10px; color: var(--sf-ink-2, var(--ink-2)); }
.big-price sup, .price sup { font-size: .42em; vertical-align: top; position: relative; top: .18em; margin-right: 2px; font-weight: 700; }
.big-features { list-style: none; padding: 16px 0 0; margin: 0 0 12px; display: grid; gap: 10px; border-top: 1px solid var(--sf-border, var(--line)); }
.big-features li { display: flex; gap: 10px; align-items: flex-start; font-size: 16px; line-height: 1.45; }
.feat-check { flex: 0 0 20px; width: 20px; height: 20px; color: var(--present-trust); margin-top: 2px; }
.take { width: calc(100% - 44px); min-height: 52px; font-size: 16px; border-radius: 12px; background: var(--present-cta); border-color: var(--present-cta); color: var(--present-cta-ink); box-shadow: 0 8px 18px color-mix(in srgb, var(--present-cta) 28%, transparent); }
.walk-nav {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 30; max-width: none;
  display: flex; align-items: center; gap: 12px; padding: 12px 16px calc(var(--safe-bottom) + 12px);
  background: color-mix(in srgb, var(--sf-surface, var(--color-surface)) 92%, transparent);
  backdrop-filter: saturate(180%) blur(18px); -webkit-backdrop-filter: saturate(180%) blur(18px);
  border-top: 1px solid var(--sf-border, var(--line));
}
.nav { min-height: 48px; min-width: 48px; border-radius: 12px; font-size: 16px; }
.walk-back, .walk-next { flex: 0 0 auto; }
.walk-nav .btn.primary.nav {
  background: var(--present-cta); border-color: var(--present-cta); color: var(--present-cta-ink);
  box-shadow: 0 6px 16px color-mix(in srgb, var(--present-cta) 28%, transparent);
}
.steps { flex: 1 1 auto; display: flex; justify-content: center; align-items: center; gap: 0; min-width: 0; overflow: hidden; }
.steps button { width: 48px; min-width: 48px; height: 48px; flex: 0 0 48px; padding: 0; border: 0; background: none; display: grid; place-items: center; }
.steps button::before { content: ""; width: 8px; height: 8px; border-radius: 4px; background: var(--sf-border-strong, var(--color-outline)); transition: all .2s; }
.steps button.on::before { width: 22px; background: var(--present-cta); }
.walk-index {
  min-height: 48px; min-width: 48px; padding: 0 8px;
  display: grid; place-items: center;
  font-size: 15px; font-weight: 700; letter-spacing: .02em;
  font-variant-numeric: tabular-nums; color: var(--sf-ink, var(--ink));
}

.body { padding: 22px 16px calc(var(--quote-bar-h, calc(var(--safe-bottom) + 168px)) + 36px); }
.expired-banner { margin: 0 0 20px; padding: 18px; border-radius: 12px; background: var(--gold-soft); color: var(--gold-ink); }
.expired-banner p { margin: 6px 0 12px; }
.declined-banner { margin: 0 0 20px; padding: 18px; border-radius: 12px; background: var(--red-soft); color: var(--red); }
.declined-banner p { margin: 6px 0 12px; }
.note { background: var(--sf-surface, var(--color-surface)); box-shadow: var(--sf-panel-edge); border-radius: 12px; padding: 16px 18px; margin-bottom: 22px; line-height: 1.55; color: var(--sf-ink-2, var(--ink-2)); white-space: pre-line; }
.note-from { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: var(--tracking-caps, .08em); color: var(--sf-ink-3, var(--ink-3)); margin-bottom: 4px; }
.step-row { margin: 4px 0 6px; align-items: center; }
@media (max-width: 767px) {
  .step-row { flex-wrap: wrap; gap: 10px; }
  .step-row .mode-switch { width: 100%; }
  .step-row .mode-switch button { flex: 1; }
}
.step { display: flex; align-items: center; gap: 10px; font-size: 16px; font-weight: 700; margin: 4px 2px 6px; }
.step span { width: 26px; height: 26px; border-radius: 50%; background: var(--present-cta); color: var(--present-cta-ink); font-size: 13px; display: grid; place-items: center; }

.options { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-items: stretch; padding: 16px 0 8px; }
.options.single { grid-template-columns: minmax(0, 520px); justify-content: center; }
.options.single.approved { grid-template-columns: minmax(0, 1fr); justify-content: stretch; }
@media (min-width: 768px) {
  .options.n2 { grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 820px; margin: 0 auto; }
  .options.n3 { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
  .options.n4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .options.n4, .options.n5 { row-gap: 30px; }
}
@media (min-width: 1100px) {
  .options.n3 { gap: 18px; }
  .options.n4 { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
}
@media (min-width: 1280px) {
  .options.n3 { gap: 20px; }
  .options { padding-left: 8px; padding-right: 8px; }
  .options.approved { padding-left: 0; padding-right: 0; }
}
@media (min-width: 768px) and (max-width: 1099px) {
  .options.n3 .opt h3 { font-size: 18px; }
  .options.n3 .price { font-size: clamp(1.75rem, 4vw, 2.125rem); }
  .options.n3 .features li { font-size: 14px; }
}
@media (max-width: 767px) {
  .hero.compact { padding-top: calc(var(--safe-top) + 6px); padding-bottom: 6px; }
  .walk-head { padding: 10px 16px 0; }
  .slide { padding: 12px 12px calc(var(--safe-bottom) + 24px); }
  .big-name { font-size: 1.25rem; }
  .big-features { padding-top: 12px; gap: 10px; }
  .big-features li { font-size: 15px; }
  .take { min-height: 52px; }
  .walk-nav { gap: 12px; padding-left: 12px; padding-right: 12px; }
  .nav { min-width: 48px; min-height: 48px; padding: 0 12px; }
}

.opt-radio {
  position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; margin: 0;
  opacity: 0; cursor: pointer;
}
.opt:focus-within { outline: 3px solid var(--blue); outline-offset: 3px; }
.opt {
  min-width: 0; position: relative; background: var(--sf-surface, var(--color-surface));
  border-radius: 16px; padding: 0 0 16px; overflow: hidden;
  box-shadow: var(--sf-panel-edge); cursor: pointer;
  display: flex; flex-direction: column;
}
.opt.dim { opacity: .4; }
.opt.sel { box-shadow: 0 0 0 2px var(--present-cta), var(--sf-panel-edge); }
.opt.rec {
  background: var(--present-accent-soft);
  box-shadow: 0 0 0 2px var(--present-accent), 0 12px 28px -8px color-mix(in srgb, var(--present-cta) 38%, transparent);
}
.opt.rec.sel {
  box-shadow: 0 0 0 2px var(--present-cta), 0 12px 28px -8px color-mix(in srgb, var(--present-cta) 38%, transparent);
}
@media (min-width: 768px) { .opt.rec { transform: translateY(-4px); } }

.opt h3, .opt .tagline, .opt .price, .opt :deep(.financing-preview), .opt .warranty, .opt .features, .opt .items, .opt .pick {
  margin-left: 16px; margin-right: 16px;
}
.opt h3 { font-size: 20px; font-weight: 700; margin-top: 14px; letter-spacing: var(--tracking-display, -.03em); text-wrap: balance; }
.tagline { color: var(--sf-ink-2, var(--ink-2)); margin: 6px 16px 0; font-size: 14px; line-height: 1.4; }
.price {
  font-size: var(--text-price-hero); font-weight: 700; letter-spacing: var(--tracking-display, -.03em);
  margin: 12px 16px 6px; color: var(--sf-ink, var(--ink)); line-height: 1; font-variant-numeric: tabular-nums;
}
.opt :deep(.financing-preview) { margin: 0 16px 10px; color: var(--sf-ink-2, var(--ink-2)); }
.warranty {
  display: inline-flex; align-items: center; gap: 7px; align-self: flex-start;
  margin: 4px 16px 12px; padding: 6px 12px 6px 9px; border-radius: 999px;
  background: var(--present-trust-soft); color: var(--sf-ink, var(--ink));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--present-trust) 42%, transparent);
  font-size: 13px; font-weight: 600;
}
.warranty-icon { color: var(--present-trust); flex: 0 0 auto; }
.big-w { font-size: 14px; padding: 7px 12px 7px 10px; margin: 8px 0 4px; }
.financing-note { margin: 12px 0 0; color: var(--sf-ink-2, var(--ink-2)); font-size: 14px; line-height: 1.45; }
.walk .financing-note { padding: 0 20px 24px; }
.financing-apply-row { margin: 16px 0 8px; }
.walk .financing-apply-row { padding: 0 20px 28px; }
.doc :deep(.financing-apply) {
  width: 100%;
  max-width: 420px;
  background: var(--present-cta);
  border-color: var(--present-cta);
  color: var(--present-cta-ink);
  box-shadow: 0 8px 18px color-mix(in srgb, var(--present-cta) 28%, transparent);
}
@media (max-width: 767px) {
  .walk .financing-note { padding-left: 16px; padding-right: 16px; }
  .walk .financing-apply-row { padding-left: 16px; padding-right: 16px; }
}
.features { list-style: none; padding: 14px 0 0; margin: 0 16px 12px; display: grid; gap: 10px; flex: 1; border-top: 1px solid var(--sf-border, var(--line)); align-content: start; }
.features li { display: flex; gap: 10px; align-items: flex-start; font-size: 15px; line-height: 1.45; }

.items { position: relative; z-index: 2; margin: 0 16px 12px; }
.items-toggle { background: none; border: 0; padding: 8px 0; min-height: 48px; color: var(--blue); font-weight: 600; font-size: 14px; }
.items-toggle span { display: inline-block; transition: transform .2s; }
.items-toggle .flip { transform: rotate(180deg); }
.items table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
.items td { padding: 6px 0; color: var(--sf-ink-2, var(--ink-2)); vertical-align: top; border-top: 1px solid var(--sf-border, var(--line)); }
.items td:last-child { text-align: right; padding-left: 10px; white-space: nowrap; }

.chosen-check {
  position: absolute; top: 8px; right: 12px; width: 28px; height: 28px; border-radius: 50%;
  display: grid; place-items: center; background: var(--present-cta); color: var(--present-cta-ink, #fff); z-index: 2;
}
.opt.rec .chosen-check { top: 40px; }
.pick {
  display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 48px; margin: auto 16px 0; border-radius: 12px;
  background: var(--sf-surface-2, var(--bg)); font-weight: 700; color: var(--sf-ink-2, var(--ink-2));
}
.radio { width: 20px; height: 20px; border-radius: 50%; border: 2px solid currentColor; opacity: .6; }
.opt.sel .pick { background: color-mix(in srgb, var(--present-cta) 14%, transparent); color: var(--sf-ink, var(--ink)); }
.opt.sel .radio { opacity: 1; background: var(--present-cta); border-color: var(--present-cta); box-shadow: inset 0 0 0 4px var(--sf-surface, #fff); }
.opt.sel .pick.approved-pick, .pick.approved-pick { background: var(--green); color: var(--color-on-primary); }
.bar .btn:disabled, .bar-cta:disabled {
  opacity: 1; background: rgba(255, 255, 255, .16); border-color: transparent; border-style: solid;
  color: #e2e8f0;
}

.addons { margin-top: 28px; }
.addons .step { margin-bottom: 12px; }
.addon-list {
  background: var(--sf-surface, var(--color-surface)); border-radius: 16px;
  box-shadow: var(--sf-panel-edge); overflow: hidden;
}
.addon {
  display: flex; align-items: center; gap: 14px; min-height: 56px; padding: 12px 16px;
  border-top: 1px solid var(--sf-border, var(--line)); cursor: pointer; background: transparent;
}
.addon:first-child { border-top: 0; }
.addon.locked { cursor: default; opacity: .78; pointer-events: none; }
.addon.on { background: color-mix(in srgb, var(--ui-primary) 6%, transparent); }
.addon input { position: absolute; opacity: 0; pointer-events: none; }
.box { flex: 0 0 22px; width: 22px; height: 22px; border-radius: 6px; border: 2px solid var(--sf-ink-2, var(--ink-2)); color: transparent; display: grid; place-items: center; }
.addon.on .box { background: var(--ui-primary); border-color: var(--ui-primary); color: #fff; }
.addon-text { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: 15px; }
.addon-text span { font-size: 13px; color: var(--sf-ink-2, var(--ink-2)); }
.addon-price { font-weight: 700; color: var(--sf-ink, var(--ink)); font-variant-numeric: tabular-nums; margin-left: auto; }

.fine { margin-top: 28px; color: var(--sf-ink-2, var(--ink-2)); font-size: 13px; line-height: 1.6; text-align: center; max-width: 560px; margin-left: auto; margin-right: auto; }
.fine p { margin: 4px 0; }
.fine a { color: var(--blue); font-weight: 600; }

.approved-banner {
  display: flex; flex-direction: column; gap: 14px; align-items: stretch;
  width: 100%; box-sizing: border-box;
  background: transparent; padding: 0; margin-bottom: 22px;
}
.approved-head { display: flex; gap: 14px; align-items: flex-start; min-width: 0; }
.approved-copy { flex: 1; min-width: 0; display: grid; gap: 4px; }
.approved-banner :deep(.handoff),
.approved-banner :deep(.summary-card) { width: 100%; max-width: none; }
@media (max-width: 360px) {
  .hero .meta { font-size: 12px; }
  .approved-banner .muted { font-size: 13px; line-height: 1.35; }
}
.tick { flex: 0 0 38px; height: 38px; border-radius: 50%; background: var(--green); color: var(--color-on-primary); display: grid; place-items: center; }

.bar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 30;
  padding: 12px 16px calc(var(--safe-bottom) + 12px);
  background: var(--sf-dock-bg, #0f172a);
  color: var(--sf-dock-ink, #fff);
  border-top: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 -8px 24px -6px rgba(15, 23, 42, 0.20);
}
.bar-inner { display: flex; align-items: center; gap: 10px; }
.bar-text { flex: 1; min-width: 0; }
.bar-actions { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.bar-kicker {
  font-size: 11px; font-weight: 600; letter-spacing: var(--tracking-caps, .08em);
  text-transform: uppercase; color: var(--sf-dock-muted, #94a3b8);
}
.bar-label { font-size: 13px; color: var(--sf-dock-secondary, #cbd5e1); font-weight: 600; }
.bar-total { font-size: 24px; font-weight: 700; letter-spacing: var(--tracking-display, -.03em); color: var(--sf-dock-ink, #fff); font-variant-numeric: tabular-nums; line-height: 1.15; }
.bar-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
.bar :deep(.financing-preview) { margin: 0; color: var(--sf-dock-secondary, #cbd5e1); font-size: 13px; }
.bar .bar-fin-compact { display: none; }
.bar-addons { font-size: 13px; color: var(--sf-dock-muted, #94a3b8); font-variant-numeric: tabular-nums; }
.bar-cta {
  min-height: 48px; padding: 0 18px; font-size: 16px; font-weight: 700; border-radius: 12px;
  background: var(--present-cta); border-color: var(--present-cta); color: var(--present-cta-ink);
  box-shadow: 0 0 0 1px color-mix(in srgb, #fff 28%, transparent), 0 8px 18px color-mix(in srgb, var(--present-cta) 35%, transparent);
}
.bar-call { min-height: 48px; width: 48px; padding: 0; border-radius: 12px; color: #fff; background: transparent; border-color: rgba(255,255,255,.24); }
.bar-decline { min-height: 48px; color: #fecaca; background: transparent; border-color: transparent; }
@media (min-width: 1280px) {
  .bar {
    left: 50%; right: auto; transform: translateX(-50%);
    width: min(720px, calc(100% - 40px));
    bottom: 20px; border-radius: 16px; padding: 12px 16px;
    border: 1px solid rgba(255, 255, 255, 0.14);
  }
}
@media (max-width: 560px) { .bar-call { display: none; } }
@media (max-width: 479px) {
  .bar { padding: 10px 12px calc(var(--safe-bottom) + 10px); }
  .bar-inner { flex-wrap: wrap; align-items: stretch; gap: 8px; }
  .bar-text { flex: 1 1 100%; width: 100%; min-width: 0; }
  .bar-option-name { display: none !important; }
  .bar .bar-fin-full { display: none !important; }
  .bar .bar-fin-compact { display: inline !important; }
  .bar-meta { flex-wrap: nowrap; align-items: center; gap: 8px; }
  .bar :deep(.financing-preview) { display: inline; margin: 0; white-space: nowrap; }
  .bar-addons {
    display: inline-flex; align-items: center; min-height: 22px; padding: 0 8px;
    border-radius: 999px; background: rgba(255, 255, 255, .10); white-space: nowrap;
  }
  .bar-actions { width: 100%; }
  .bar-decline { flex: 0 0 auto; min-width: 72px; padding: 0 12px; }
  .bar-cta { flex: 1 1 auto; padding: 0 12px; min-width: 0; font-size: 15px; }
  .bar-label { white-space: nowrap; font-size: 14px; }
  .fine { margin-bottom: 8px; }
}
@media (max-width: 420px) {
  .fine { margin-bottom: 8px; }
}

.typed-sig, .sign-ctrl { width: 100%; margin-top: 10px; min-height: 44px; justify-content: center; }
.sign-ctrl.btn.ghost.sm { width: auto; margin-top: 0; min-height: 44px; min-width: 44px; }
.consent { display: flex; gap: 12px; align-items: center; min-height: 44px; margin-top: 14px; font-size: 13px; line-height: 1.45; color: var(--ink-2); cursor: pointer; }
.consent input { flex: 0 0 44px; width: 44px; height: 44px; margin: 0; accent-color: var(--green); }
.sign-err { margin: 12px 0 0; padding: 10px 12px; border-radius: 12px; background: var(--red-soft); color: var(--red); font-weight: 600; font-size: 14px; }
.summary-box { background: var(--sf-surface-2, var(--bg)); border-radius: 12px; padding: 12px 14px; display: grid; gap: 6px; font-size: 15px; }
.summary-strip { font-weight: 700; font-variant-numeric: tabular-nums; padding-bottom: 8px; border-bottom: 1px solid var(--sf-border, var(--line)); }
.summary-box .tot { border-top: 1px solid var(--line); padding-top: 8px; margin-top: 2px; font-weight: 800; font-size: 17px; }
.confirm-approval.btn.green {
  min-height: 52px; margin-top: 14px; font-size: 17px;
  background: var(--present-cta); border-color: var(--present-cta); color: var(--present-cta-ink);
  box-shadow: 0 8px 18px color-mix(in srgb, var(--present-cta) 28%, transparent);
}

.moment {
  position: fixed; inset: 0; z-index: 70; overflow-y: auto; overscroll-behavior: contain;
  padding: calc(var(--safe-top) + 24px) 24px calc(var(--safe-bottom) + 24px);
  background: var(--sf-canvas, var(--bg)); color: var(--ink);
}
.moment-inner {
  box-sizing: border-box; width: 100%; max-width: 520px; margin: 0 auto;
  min-height: calc(100dvh - var(--safe-top) - var(--safe-bottom) - 48px);
  display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;
}
.celebrate-mark { position: relative; display: grid; place-items: center; }
.moment h2 { margin: 16px 0 0; font-size: clamp(32px, 8vw, 44px); font-weight: 700; letter-spacing: var(--tracking-display, -.03em); line-height: 1.05; text-wrap: balance; }
.moment h2:focus { outline: 3px solid var(--blue); outline-offset: 4px; }
.moment-signed { margin: 6px 0 0; font-size: 16px; color: var(--ink-2); }
.sr-total { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.moment-actions { width: min(100%, 320px); margin-top: 22px; }
.moment-actions + .moment-done {
  margin-top: 4px; min-width: 0; background: transparent; border-color: transparent;
  color: var(--ink-2); box-shadow: none; font-size: 16px;
}
.moment-done { min-height: 48px; min-width: 180px; margin-top: 28px; padding: 0 22px; border-radius: 12px; background: var(--navy); border-color: var(--navy); color: var(--color-on-primary); font-size: 16px; }

html.dark .bar-cta { background: var(--present-cta); border-color: var(--present-cta); color: var(--present-cta-ink); }
html.dark .moment h2 { color: var(--ink); }

@media print {
  .hero { padding-bottom: 22px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .options { display: grid !important; grid-template-columns: repeat(3, 1fr) !important; }
  .opt { box-shadow: none; break-inside: avoid; transform: none !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .pick { display: none; }
}
</style>
