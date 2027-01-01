<script setup lang="ts">
import { hasDiscount } from '../../../../shared/utils/linePricing'
import { previewFinancing } from '~/utils/financing'
import type { CatalogItem, QuoteOption, QuoteStatus, SavedCustomer } from '~/utils/types'
import { hasCustomerDetails, searchCustomers } from '~/utils/customers'
import { setOpenQuote } from '~/composables/useStore'
import { cloneOption, customerQuoteTitle, listedOptions, markAddedBy, money, optionTotal, uid } from '~/utils/helpers'
import { encodeQuote, toShared } from '~/utils/share'
import { unpricedLinesOnQuote } from '~/utils/starter'
import { jobStatusLabel } from '~/utils/jobs'
import { expiryLabel, isExpired } from '~/utils/expiry'
import { CUSTOMER_NAME_HINT_AT, CUSTOMER_NAME_MAX } from '~/utils/names'
import { quoteContentProblem, quoteIsZeroTotal } from '~/utils/quoteValidation'
import { QUOTE_STATUS } from '~/utils/status'
import { SAVED_UPLOADING, saveMark, saveNotice, settledWithin } from '~/utils/sync'
import { textUrl } from '~/utils/phone'
import { quoteNeedsResend, releaseChase, stampQuoteContentEdit } from '~/utils/quoteFollowUp'
import { MAX_RECIPIENTS, looksLikeEmail, normalizeRecipients } from '~/utils/recipients'
import { nextCelebrateApproved } from '~/utils/motion'

// Detail screen: own bottom action bar instead of the tab bar.
// Default layout keeps the desktop sidebar; compactTabs stays off so phones
// still get a full-screen quote with Back, matching jobs and customers.
definePageMeta({ layout: 'default', compactTabs: false })

const route = useRoute()
const router = useRouter()
const { state, sync, duplicateQuote, deleteQuote, saveAsTemplate, addOnFromCatalog, useCustomerOnQuote, saveQuoteCustomer, jobForQuote, markApproved } = useStore()
const job = computed(() => q.value ? jobForQuote(q.value.id) : undefined)
const validUntil = computed(() => q.value ? expiryLabel(q.value.createdAt, state.settings.validDays) : '')
const expired = computed(() => !!q.value && !q.value.approval && isExpired(q.value.createdAt, state.settings.validDays))
const { session, can } = useSession()
const { templatesForTrade } = useTrade()
const shownTemplates = computed(() => templatesForTrade(state.templates))
function extraCost(raw: string): number | undefined {
  if (raw.trim() === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return undefined
  return n
}
const api = useApi()
const appToast = useAppToast()
const q = computed(() => state.quotes.find((x) => x.id === route.params.id))
const unpriced = computed(() => (q.value ? unpricedLinesOnQuote(q.value.options, state.catalog) : 0))
const quoteProblem = computed(() => q.value ? quoteContentProblem(q.value) : null)
const needsResend = computed(() => quoteNeedsResend(q.value))

// Stamp the quote as edited when its content changes here. Follow-up marks
// are not in this list: they are not a new version for the customer.
// A sync pull also rewrites the open quote in place; that isn't an edit, and
// stamping it made this device re-upload the pulled copy, which could
// overwrite a newer save from another device that landed in between
// (roles.spec: qty 3 -> 1).
watch(() => q.value && JSON.stringify([q.value.customer, q.value.options, q.value.addOns, q.value.title, q.value.note, q.value.showItems]), (n, o) => {
  if (q.value && o && sync.hasLocalEdits('quotes', q.value)) stampQuoteContentEdit(q.value)
})
// "Jane Smith's quote" while the title is still automatic. Typing your own
// title turns this off for that quote.
watch(() => q.value?.customer.name, (name) => {
  if (!q.value?.autoTitle) return
  const t = name?.trim() ? customerQuoteTitle(name) : q.value.autoTitle
  if (q.value.title !== t) q.value.title = t
})
function titleEdited() { if (q.value) q.value.autoTitle = undefined }

// Options added in this session start expanded; template options start collapsed.
const fresh = reactive(new Set<string>())
const addingOption = ref(false)
const addingExtra = ref(false)
const sending = ref(false)
const more = ref(false)
const confirmingDelete = ref(false)
const toast = ref('')
// The Send / Present bar: content always ends above it (it used to cover "Add option").
const actionbar = ref<HTMLElement>()
useBarHeight(actionbar, '--actionbar-h')
let toastT: ReturnType<typeof setTimeout>
const say = (m: string) => { toast.value = m; clearTimeout(toastT); toastT = setTimeout(() => (toast.value = ''), 2200) }

const range = computed(() => {
  const t = q.value?.options.map(optionTotal) ?? []
  if (!t.length) return 'No options yet'
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)} – ${money(hi)}`
})

function addOption(src?: QuoteOption) {
  addingOption.value = false
  // An option pulled in from another template keeps its ribbon only if
  // nothing on this quote is recommended yet.
  const o = src
    ? { ...cloneOption(src), badge: q.value!.options.some((x) => x.badge) ? '' : src.badge }
    : { id: uid(), tier: ['Good', 'Better', 'Best'][q.value!.options.length] ?? `Option ${q.value!.options.length + 1}`, name: '', tagline: '', badge: '', features: [], items: [] }
  if (!can.manage) markAddedBy(o, session.member!.userId)
  fresh.add(o.id)
  q.value!.options.push(o)
}
function onlyRecommend(id: string) {
  for (const o of q.value!.options) if (o.id !== id) o.badge = ''
}
function dupOption(i: number) {
  const c = cloneOption(q.value!.options[i]!)
  c.badge = ''
  c.name = `${c.name} (copy)`
  if (!can.manage) markAddedBy(c, session.member!.userId)
  fresh.add(c.id)
  q.value!.options.splice(i + 1, 0, c)
}
function moveOption(i: number, dir: -1 | 1) {
  const o = q.value!.options
  const [x] = o.splice(i, 1)
  o.splice(i + dir, 0, x!)
}
function addExtra(c: CatalogItem | null, variantId?: string) {
  addingExtra.value = false
  if (!c && !can.manage) return
  const extra = c ? addOnFromCatalog(c, variantId) : { id: uid(), name: '', price: 0, selected: false }
  if (!can.manage) extra.addedBy = session.member!.userId
  q.value!.addOns.push(extra)
}

// ---------------------------------------------------------- sending
// Opening "Send" makes the customer's link first (short URL, saved on the
// server, tracks views, takes the signature). iPhone only lets a page open
// Messages/Share right after a tap, so the buttons below use the ready link
// instantly instead of waiting on the network after you tap.
const linkUrl = ref('')
const linkState = ref<'idle' | 'making' | 'ready' | 'offline' | 'error'>('idle')
const linkErr = ref('')

const confirmingZero = ref(false)
function openSend() {
  if (quoteProblem.value) {
    say(quoteProblem.value)
    return
  }
  if (quoteIsZeroTotal(q.value) && !confirmingZero.value) {
    confirmingZero.value = true
    return
  }
  confirmingZero.value = false
  sending.value = true
}
function confirmZeroSend() {
  confirmingZero.value = false
  sending.value = true
}

async function prepareLink() {
  linkUrl.value = ''
  linkErr.value = ''
  linkState.value = 'making'
  const make = () => api<{ url: string }>('/api/links', 'POST', {
    orgId: session.member!.orgId, quoteId: q.value!.id, snapshot: toShared(q.value!, state.settings),
  })
  try {
    await sync.run() // the quote must be saved before it can be sent
    let r: { url: string }
    try { r = await make() } catch (e) {
      if (!/saving/i.test((e as Error).message)) throw e
      await sync.run()
      r = await make()
    }
    linkUrl.value = r.url
    linkState.value = 'ready'
    markSent()
  } catch (e) {
    if (!navigator.onLine) {
      // No signal: an all-in-one link still works (no view tracking or online signing).
      linkUrl.value = `${location.origin}/view#${await encodeQuote(q.value!, state.settings)}`
      linkState.value = 'offline'
      markSent()
    } else {
      linkErr.value = (e as Error).message
      linkState.value = 'error'
    }
  }
}
watch(sending, (open) => { if (open) prepareLink() })

const firstName = () => q.value!.customer.name.trim().split(/\s+/)[0]
const markSent = () => {
  const now = new Date().toISOString()
  if (q.value!.status !== 'approved') q.value!.status = 'sent'
  if (q.value!.declinedAt) q.value!.declinedAt = null
  q.value!.lastSentAt = now
  q.value!.updatedAt = now
  releaseChase(q.value!)
  void sync.run()
}
const greeting = () => `Hi${firstName() ? ' ' + firstName() : ''}`

// Nothing sends from the Send sheet directly. Text and Email open this
// confirmation first; only its Send button fires.
const confirming = ref<null | 'text' | 'email'>(null)
const recipients = ref<string[]>([])
const recipientDraft = ref('')
const recipientErr = ref('')
function askConfirm(kind: 'text' | 'email') {
  recipients.value = kind === 'email' ? normalizeRecipients([q.value!.customer.email]) : []
  recipientDraft.value = ''
  recipientErr.value = ''
  confirming.value = kind
}
function addRecipients() {
  const parts = recipientDraft.value.split(/[\s,;]+/).filter(Boolean)
  if (!parts.length) return true
  const bad = parts.find((p) => !looksLikeEmail(p))
  if (bad) { recipientErr.value = `“${bad.slice(0, 60)}” is not a valid email`; return false }
  const next = normalizeRecipients([...recipients.value, ...parts])
  if (next.length > MAX_RECIPIENTS) { recipientErr.value = `Send to at most ${MAX_RECIPIENTS} emails at a time`; return false }
  recipients.value = next
  recipientDraft.value = ''
  recipientErr.value = ''
  return true
}
const removeRecipient = (e: string) => { recipients.value = recipients.value.filter((x) => x !== e) }
const confirmTitle = computed(() => q.value ? (customerQuoteTitle(q.value.customer.name) || `Quote #${q.value.number}`) : '')
const confirmOptions = computed(() => (q.value ? listedOptions<QuoteOption>(q.value.options) : []).map((o) => ({ id: o.id, name: o.name, tier: o.tier, total: money(optionTotal(o)) })))
async function confirmSend() {
  if (confirming.value === 'text') { confirming.value = null; return textCustomer() }
  if (!addRecipients()) return
  if (!recipients.value.length) { recipientErr.value = 'Add an email to send to'; return }
  const to = recipients.value
  confirming.value = null
  await emailCustomer(to)
}

function textCustomer() {
  const body = `${greeting()}, here's your quote from ${state.settings.businessName}: ${linkUrl.value}`
  markSent()
  sending.value = false
  const sms = textUrl(q.value!.customer.phone)
  if (sms) location.href = `${sms}?&body=${encodeURIComponent(body)}`
}
// Sent by the server from no-reply@squatchflow.com (replies come to the
// business email). No signal: falls back to the phone's mail app.
const emailing = ref(false)
async function emailCustomer(to: string[]) {
  if (linkState.value === 'offline') return mailCustomer(to)
  emailing.value = true
  try {
    await api('/api/quotes/email', 'POST', {
      orgId: session.member!.orgId, quoteId: q.value!.id, snapshot: toShared(q.value!, state.settings), to,
    })
    markSent()
    sending.value = false
    say(`Emailed to ${to.join(', ')}`)
  } catch (e) {
    linkErr.value = (e as Error).message
    linkState.value = 'error'
  } finally {
    emailing.value = false
  }
}
function mailCustomer(to: string[]) {
  const body = `${greeting()},\n\nHere's your quote from ${state.settings.businessName}. Tap the link to see your options and approve:\n\n${linkUrl.value}\n\nThanks,\n${state.settings.preparedBy || state.settings.businessName}\n${state.settings.phone}`
  markSent()
  sending.value = false
  location.href = `mailto:${to.join(',')}?subject=${encodeURIComponent(`Your quote #${q.value!.number} from ${state.settings.businessName}`)}&body=${encodeURIComponent(body)}`
}
async function copyLink() {
  try { await navigator.clipboard.writeText(linkUrl.value); say('Link copied') } catch { say('Couldn’t copy. Press and hold the link instead.') }
}
async function shareLink() {
  const url = linkUrl.value
  markSent()
  sending.value = false
  if (navigator.share) {
    try { await navigator.share({ title: `Quote #${q.value!.number}`, url }) } catch { /* cancelled */ }
  } else {
    await navigator.clipboard.writeText(url)
    say('Link copied')
  }
}

const activity = computed(() => q.value ? state.activity[q.value.id] : undefined)
const ago = (iso: string) => {
  const d = new Date(iso), now = new Date()
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return `today ${time}`
  const y = new Date(now); y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return `yesterday ${time}`
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`
}

function saveTemplate() {
  more.value = false
  const name = prompt('Template name', q.value!.title)
  if (!name) return
  saveAsTemplate(q.value!, name)
  say('Saved to templates')
}
// No "are you sure?" box: delete, go back to the list, and offer Undo there.
// (It can also be restored later from Recently deleted.)
function remove() {
  more.value = false
  confirmingDelete.value = true
}
function confirmRemove() {
  confirmingDelete.value = false
  const n = q.value!.number
  const undo = deleteQuote(q.value!.id)
  router.replace('/quotes')
  appToast.show(`Quote #${n} deleted`, { label: 'Undo', run: undo })
}
function dup() {
  more.value = false
  const n = duplicateQuote(q.value!.id)
  if (n) router.push(`/q/${n.id}`)
}
// ---------------------------------------------------------- customer
const pickingCustomer = ref(false)
const nameFocused = ref(false)
const linkedCustomer = computed(() => q.value?.customerId ? state.customers.find((c) => c.id === q.value!.customerId) : undefined)
// While typing a name for a quote with no saved customer yet, offer matches
// so the same person isn't saved twice.
const suggestions = computed(() => {
  if (!q.value || !nameFocused.value || q.value.customerId) return []
  return searchCustomers(state.customers, q.value.customer.name, 4)
})
function blurName() { setTimeout(() => (nameFocused.value = false), 150) }
function chooseCustomer(c: SavedCustomer) {
  if (!c.name.trim()) {
    appToast.show('Add the customer’s name before putting them on a quote.')
    return
  }
  useCustomerOnQuote(q.value!, c)
  pickingCustomer.value = false
  nameFocused.value = false
}
function newCustomerForQuote() {
  // Start fresh: clear the details and unlink, so a new customer gets saved.
  q.value!.customerId = undefined
  Object.assign(q.value!.customer, { name: '', phone: '', email: '', address: '' })
  pickingCustomer.value = false
}
// Auto-save the customer when you leave the quote (back, Present, Send…), once
// everything's typed: saving mid-typing would make "Jo" a customer, or a
// duplicate before you reach the phone number that matches someone saved.
// A quote already linked to a customer keeps it updated as you type.
onMounted(() => setOpenQuote(String(route.params.id)))
let custT: ReturnType<typeof setTimeout> | undefined
watch(() => q.value && JSON.stringify(q.value.customer), () => {
  clearTimeout(custT)
  if (q.value?.customerId) custT = setTimeout(() => { if (q.value) saveQuoteCustomer(q.value) }, 1200)
})
function saveCustomerNow() {
  clearTimeout(custT)
  if (q.value) saveQuoteCustomer(q.value)
}
// Everything already saves as you type. The button saves the customer now
// (instead of on leaving) and uploads right away, so you can see it's done.
const saveState = ref<'idle' | 'saving' | 'saved'>('idle')
let savedT: ReturnType<typeof setTimeout> | undefined
async function saveNow() {
  if (!q.value || saveState.value === 'saving') return
  if (!q.value.customer.name.trim()) { say('Add the customer’s name.'); return }
  saveMark('tap')
  saveState.value = 'saving'
  saveCustomerNow()
  // The note is already in memory. Write it before any upload attempt, so a
  // hung session refresh cannot delay the copy on this device.
  sync.persist()
  saveMark('persisted')
  // The lists are already on disk. A pull that is stuck in the session
  // refresh must not hold the toast: when we already know the network is
  // down, say so and let that pull finish behind the button.
  const done = sync.run()
  const offline = sync.knownOffline()
  const waited = offline ? false : await settledWithin(done)
  saveMark(waited ? 'run:back' : 'run:ui')
  saveState.value = 'saved'
  // The cap only covers the button. The run keeps going, so a slow connection
  // is still uploading, not waiting on signal.
  say(offline ? saveNotice('offline') : waited ? saveNotice(sync.status.state) : SAVED_UPLOADING)
  saveMark('toast')
  clearTimeout(savedT)
  savedT = setTimeout(() => { saveState.value = 'idle' }, 1600)
}
onBeforeUnmount(() => clearTimeout(savedT))
onBeforeRouteLeave(() => { setOpenQuote(''); saveCustomerNow() })
onBeforeUnmount(() => setOpenQuote(''))
// App sent to the background mid-quote: save then too.
const onHide = () => { if (document.visibilityState === 'hidden') saveCustomerNow() }
onMounted(() => document.addEventListener('visibilitychange', onHide))
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onHide))

// ---------------------------------------------------------- signed copy
const agreement = useAgreement()
const pdfBusy = ref(false)
// Signed in person while offline: send the signed copy now that we're back.
onMounted(() => { if (q.value?.approval?.via === 'device') void agreement.deliver(q.value.id) })
async function openPdf() {
  // Open the tab inside the tap (iPhone blocks pop-ups opened after a wait).
  const win = window.open('', '_blank')
  pdfBusy.value = true
  try {
    await sync.run()
    const url = await agreement.open(q.value!.id)
    if (win) win.location.href = url
    else location.href = url
  } catch (e) {
    win?.close()
    say((e as Error).message)
  } finally { pdfBusy.value = false }
}
async function resendPdf() {
  more.value = false
  pdfBusy.value = true
  try {
    await sync.run()
    const to = await agreement.resend(q.value!.id)
    say(to.length ? `Signed copy sent to ${to.join(', ')}` : 'No email on file to send to')
  } catch (e) { say((e as Error).message) } finally { pdfBusy.value = false }
}

const MOVES: Array<{ status: QuoteStatus, label: string, icon: string }> = [
  { status: 'sent', label: 'Mark sent', icon: 'i-lucide-send' },
  { status: 'approved', label: 'Mark approved', icon: 'i-lucide-circle-check' },
  { status: 'declined', label: 'Mark declined', icon: 'i-lucide-circle-x' },
  { status: 'draft', label: 'Back to draft', icon: 'i-lucide-undo-2' },
]
// Tapping Approved (no signature yet) is the owner/admin override for a
// customer who said yes in person or on the phone. It's a real approval: it
// records who marked it and creates the job, the same as a signature does.
const markingApproved = ref(false)
const markOptionId = ref<string>()
const myName = computed(() => session.member?.displayName || session.member?.email || 'the office')
const statusDisabled = (s: QuoteStatus) => !!q.value?.approval
  ? s !== 'approved'
  : s === 'approved' && !can.manage && q.value?.status !== 'approved'
const statusMoves = computed(() => q.value ? MOVES.filter((m) => m.status !== q.value!.status && !statusDisabled(m.status)) : [])
const statusStyle = computed(() => QUOTE_STATUS[expired.value && (q.value?.status === 'draft' || q.value?.status === 'sent') ? 'expired' : q.value?.status ?? 'draft'])
const steps = computed(() => [{ label: 'Draft', bad: false }, { label: 'Sent', bad: false }, q.value?.status === 'declined' ? { label: 'Declined', bad: true } : { label: 'Approved', bad: false }])
const stepAt = computed(() => ({ draft: 0, sent: 1, approved: 2, declined: 2 })[q.value?.status ?? 'draft'])
function setStatus(status: QuoteStatus) {
  if (!q.value) return
  if (q.value.approval) status = 'approved'
  if (status === 'approved' && !q.value.approval && q.value.status !== 'approved') {
    if (!can.manage) return
    if (quoteProblem.value) { say(quoteProblem.value); return }
    if (!q.value.options.length) { say('Add an option first'); return }
    markOptionId.value = q.value.options.length === 1 ? q.value.options[0]!.id : undefined
    markingApproved.value = true
    return
  }
  const wasDeclined = q.value.status === 'declined'
  q.value.status = status
  q.value.updatedAt = new Date().toISOString()
  if (status === 'declined') q.value.declinedAt = q.value.updatedAt
  else if (wasDeclined) q.value.declinedAt = null
}
const markExtras = computed(() => q.value?.addOns.filter((a) => a.selected) ?? [])
const markTotal = computed(() => {
  const o = q.value?.options.find((x) => x.id === markOptionId.value)
  return o ? optionTotal(o) + markExtras.value.reduce((t, a) => t + a.price, 0) : 0
})
const celebrateApproved = ref(false)
watch(() => [q.value?.id, q.value?.approval?.at ?? ''] as const, (next, prev) => {
  celebrateApproved.value = nextCelebrateApproved(celebrateApproved.value, next, prev)
})
function confirmMarkApproved() {
  if (!q.value || !markOptionId.value || !can.manage) return
  markApproved(q.value, markOptionId.value, { userId: session.member!.userId, name: myName.value })
  markingApproved.value = false
  void sync.run()
  const job = jobForQuote(q.value.id)
  appToast.show('Approved · job created', job ? { label: 'View job', run: () => navigateTo(`/jobs/${job.id}`) } : undefined)
}
const approvedOption = computed(() => q.value?.options.find((o) => o.id === q.value?.approval?.optionId))
const approvedHow = computed(() => {
  const a = q.value?.approval
  if (!a) return ''
  if (a.via === 'link') return 'signed from their link'
  if (a.via === 'owner') return `marked approved by ${a.markedBy || 'the office'}`
  return 'signed in person'
})
/** Owner-marked approvals have no signature, so there is no signed agreement. */
const signed = computed(() => !!q.value?.approval && q.value.approval.via !== 'owner')
const equipChip = (e: { id: string, kind: string, brand?: string, model?: string, size?: string }) => ({
  id: e.id,
  label: `${e.kind === 'door' ? 'Door' : 'Opener'} · ${[e.brand, e.model, e.size].filter(Boolean).join(' ') || 'Unnamed'}`,
  icon: e.kind === 'door' ? 'i-lucide-warehouse' : 'i-lucide-cog',
})
const customerEquipment = computed(() => q.value?.customerId ? state.equipment.filter((e) => e.customerId === q.value!.customerId) : [])
</script>

<template>
  <div v-if="q">
    <header class="topbar">
      <div class="side"><NuxtLink to="/quotes" class="btn ghost sm back"><UIcon name="i-lucide-chevron-left" class="size-5" /> Quotes</NuxtLink></div>
      <h1>Quote #{{ q.number }}</h1>
      <div class="side end">
        <UButton size="md" class="min-h-[48px] min-w-[44px] justify-center" :loading="saveState === 'saving'" :icon="saveState === 'saved' ? 'i-lucide-check' : undefined" @click="saveNow">{{ saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : 'Save' }}</UButton>
        <UButton size="md" color="neutral" variant="ghost" icon="i-lucide-ellipsis" aria-label="More" class="min-h-[44px] min-w-[44px] justify-center" @click="more = true"><span class="more-word">More</span></UButton>
      </div>
    </header>

    <div class="page" style="padding-bottom:calc(var(--actionbar-h, calc(var(--safe-bottom) + 96px)) + 24px + var(--syncchip-h, 0px))">
      <!-- Status is shown, not a control: the stepper says where the quote is,
           and only the moves that make sense now are offered as buttons. -->
      <section class="status-card" aria-label="Quote status">
        <div class="st-head">
          <StatusBadge :status="statusStyle" data-testid="quote-status" />
          <p class="valid-line" :class="{ expired }" data-testid="valid-until">
            {{ expired ? 'Expired' : 'Valid until' }} {{ validUntil }}<template v-if="expired"> · customers can’t approve this version</template>
          </p>
        </div>
        <ol class="stepper">
          <li v-for="(st, i) in steps" :key="st.label" :class="{ done: i < stepAt || (q.status === 'approved' && i === 2), now: i === stepAt && q.status !== 'approved', bad: st.bad }" :aria-current="i === stepAt ? 'step' : undefined">
            <span class="dot"><UIcon v-if="i < stepAt || (q.status === 'approved' && i === 2)" name="i-lucide-check" class="size-3.5" /><UIcon v-else-if="st.bad" name="i-lucide-x" class="size-3.5" /></span>
            <span class="st-label">{{ st.label }}</span>
          </li>
        </ol>
        <div v-if="statusMoves.length" class="st-actions">
          <UButton v-for="m in statusMoves" :key="m.status" size="lg" color="neutral" variant="outline" :icon="m.icon" class="st-move" @click="setStatus(m.status)">{{ m.label }}</UButton>
        </div>
      </section>
      <div v-if="needsResend" class="warn-box resend-warning" role="status">
        <UIcon name="i-lucide-triangle-alert" class="size-5 shrink-0" aria-hidden="true" />
        <span class="grow"><strong>The customer link has an older version.</strong><br><span class="resend-sub">Send again before they approve so they see these changes.</span></span>
        <button type="button" class="btn soft" @click="openSend">Update link</button>
      </div>
      <!-- Signed, or marked Approved by hand (said yes on the phone): either way it can become a job. -->
      <template v-if="q.approval || q.status === 'approved'">
        <UButton v-if="job" :to="`/jobs/${job.id}`" block size="xl" icon="i-lucide-briefcase" trailing-icon="i-lucide-chevron-right" class="job-btn">View job · {{ jobStatusLabel(job) }}</UButton>
        <UButton v-else :to="`/jobs/new?quote=${q.id}`" block size="xl" icon="i-lucide-hammer" class="job-btn">Create job</UButton>
      </template>

      <div v-if="q.approval" class="card approved">
        <div v-if="celebrateApproved" class="celebrate-mark">
          <CelebrationBurst />
          <CheckDraw :size="36" />
        </div>
        <div v-else class="tick"><UIcon name="i-lucide-check" class="size-5" /></div>
        <div style="flex:1">
          <strong>{{ approvedOption?.name ?? 'Option removed' }} · {{ money(q.approval.total) }}</strong>
          <div class="muted" style="font-size:14px">
            {{ q.approval.signedName }} · {{ new Date(q.approval.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}
            · <span data-testid="approved-how">{{ approvedHow }}</span>
          </div>
        </div>
        <img v-if="q.approval.signature" :src="q.approval.signature" alt="Signature">
      </div>
      <div v-else-if="activity?.views" class="viewed">
        <UIcon name="i-lucide-eye" class="size-5 shrink-0" aria-hidden="true" />
        <span>Viewed <strong>{{ activity.views }}×</strong><template v-if="activity.lastViewed"> · last {{ ago(activity.lastViewed) }}</template></span>
      </div>
      <p v-if="q.followedUpAt" class="viewed" data-testid="followed-up-on">Followed up {{ ago(q.followedUpAt) }}</p>
      <p v-if="q.lostAt" class="viewed" data-testid="quote-marked-lost">Marked lost {{ ago(q.lostAt) }}. It stays off the follow-up list.</p>
      <p v-else-if="q.snoozeUntil && Date.parse(q.snoozeUntil) > Date.now()" class="viewed" data-testid="quote-snoozed">Snoozed until {{ new Date(q.snoozeUntil).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}</p>

      <UButton v-if="signed" block size="lg" color="neutral" variant="soft" icon="i-lucide-file-text" class="mt-2" :loading="pdfBusy" @click="openPdf">{{ pdfBusy ? 'Opening…' : 'Signed copy (PDF)' }}</UButton>

      <div class="section-title">
        Customer
        <span class="spacer" />
        <NuxtLink v-if="linkedCustomer" :to="`/customers/${linkedCustomer.id}`" class="saved-chip"><UIcon name="i-lucide-user-check" class="size-3.5" />Saved customer</NuxtLink>
        <UButton size="md" color="primary" variant="soft" :icon="q.customerId ? 'i-lucide-repeat' : 'i-lucide-users'" @click="pickingCustomer = true">{{ q.customerId ? 'Change' : 'Choose saved' }}</UButton>
      </div>
      <div class="card pad grid2">
        <label class="field name-field">
          <span>Name</span>
          <input v-model="q.customer.name" class="input" autocomplete="off" autocapitalize="words" :maxlength="CUSTOMER_NAME_MAX" placeholder="Jane Smith" @focus="nameFocused = true" @blur="blurName">
          <small v-if="q.customer.name.length >= CUSTOMER_NAME_HINT_AT" class="name-limit" role="status">{{ q.customer.name.length }}/{{ CUSTOMER_NAME_MAX }} characters</small>
          <div v-if="suggestions.length" class="suggest">
            <div class="suggest-h">Saved customers</div>
            <button v-for="c in suggestions" :key="c.id" type="button" class="suggest-row" @mousedown.prevent @click="chooseCustomer(c)">
              <strong>{{ c.name }}</strong>
              <span class="muted">{{ [c.address, c.phone].filter(Boolean).join(' · ') }}</span>
            </button>
          </div>
        </label>
        <label class="field"><span>Mobile</span><input v-model="q.customer.phone" class="input" type="tel" inputmode="tel" placeholder="469-555-0100"></label>
        <label class="field"><span>Email</span><input v-model="q.customer.email" class="input" type="email" inputmode="email" autocapitalize="off" placeholder="jane@email.com"></label>
        <label class="field"><span>Address</span><AddressInput v-model="q.customer.address" /></label>
        <!-- Tap, don't type: the customer's saved doors and openers as chips. -->
        <div v-if="customerEquipment.length" class="field equip-field">
          <span id="equip-l">Equipment</span>
          <div class="chips" role="radiogroup" aria-labelledby="equip-l">
            <button
              v-for="e in [{ id: '', label: 'Not specified', icon: 'i-lucide-circle-dashed' }, ...customerEquipment.map(equipChip)]" :key="e.id"
              type="button" role="radio" class="chip-btn" :aria-checked="(q.equipmentId ?? '') === e.id" @click="q.equipmentId = e.id"
            ><UIcon :name="e.icon" class="size-4" />{{ e.label }}</button>
          </div>
        </div>
      </div>
      <p v-if="!q.customerId && hasCustomerDetails(q.customer)" class="muted autosave">New customer · saves to Customers when you leave this quote</p>

      <div class="section-title">Job</div>
      <div class="card pad" style="display:grid;gap:12px">
        <label class="field"><span>Quote title</span><input v-model="q.title" class="input" @input="titleEdited"></label>
        <div class="field">
          <div class="note-head"><label for="q-note">Note to customer</label><DictateButton v-model="q.note" /></div>
          <textarea id="q-note" v-model="q.note" class="input" rows="2" placeholder="What I found today and what I recommend…" />
        </div>
        <p v-if="hasDiscount(q.options)" class="muted">Discounted quotes show customers the option totals only.</p>
        <label v-else class="toggle"><input v-model="q.showItems" type="checkbox">Let the customer see the price breakdown</label>
      </div>

      <div class="section-title">Options <span class="count">{{ q.options.length }}</span></div>
      <p v-if="quoteProblem" class="warn-box quote-problem" role="alert">{{ quoteProblem }}</p>
      <p v-if="unpriced" class="warn-box unpriced" role="status" data-testid="unpriced-warning">
        {{ unpriced }} {{ unpriced === 1 ? 'item still needs' : 'items still need' }} a price. <NuxtLink to="/pricebook" class="link">Set prices</NuxtLink>
      </p>
      <div class="opts">
        <OptionEditor
          :financing="previewFinancing(state.settings)"
          v-for="(o, i) in q.options" :key="o.id" :option="o" :index="i" :count="q.options.length" :start-open="fresh.has(o.id)"
          @remove="q.options.splice(i, 1)" @duplicate="dupOption(i)" @move="moveOption(i, $event)" @highlight="onlyRecommend(o.id)"
        />
        <button class="add-opt" @click="addingOption = true"><UIcon name="i-lucide-plus" class="size-5" />Add option</button>
      </div>

      <div class="section-title">Optional extras <span class="title-hint">· customer can tick these</span></div>
      <div class="list">
        <div v-for="(a, i) in q.addOns" :key="a.id" class="list-row extra">
          <input v-model="a.name" class="input bare" style="flex:1;min-width:0" placeholder="Extra">
          <div v-if="can.manage" class="money-in" style="width:104px"><span>$</span><input :value="a.price" class="input" inputmode="decimal" aria-label="Price" @input="a.price = Number(($event.target as HTMLInputElement).value) || 0"></div>
          <div v-if="can.manage" class="money-in" style="width:104px"><span>$</span><input :value="a.cost ?? ''" class="input" inputmode="decimal" placeholder="Cost" aria-label="Unit cost" @input="a.cost = extraCost(($event.target as HTMLInputElement).value)"></div>
          <span v-else class="tabular extra-price" data-testid="locked-price">{{ money(a.price) }}</span>
          <UButton v-if="can.reduce(a)" color="error" variant="ghost" size="lg" icon="i-lucide-x" aria-label="Remove" @click="q.addOns.splice(i, 1)" />
        </div>
        <button class="list-row add-row" @click="addingExtra = true"><UIcon name="i-lucide-plus" class="size-5" />Add extra</button>
      </div>
    </div>

    <!-- Bottom action bar -->
    <div ref="actionbar" class="actionbar no-print">
      <div class="ab-inner">
        <div class="ab-text">
          <div class="ab-count">{{ q.options.length }} option{{ q.options.length === 1 ? '' : 's' }}</div>
          <div class="tabular ellipsis ab-range">{{ range }}</div>
        </div>
        <UButton size="xl" color="neutral" variant="outline" icon="i-lucide-send" class="ab-btn" :disabled="!q.options.length" @click="openSend">Send</UButton>
        <UButton :to="`/q/${q.id}/present`" size="xl" icon="i-lucide-presentation" class="ab-btn" :class="{ disabled: !!quoteProblem }" :aria-disabled="quoteProblem ? 'true' : undefined">Present</UButton>
      </div>
    </div>

    <!-- Add-option sheet -->
    <div v-if="addingOption" class="sheet-backdrop" @click.self="addingOption = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Add option</h2><button class="btn ghost sm" @click="addingOption = false">Cancel</button></div>
        <button class="btn soft block" style="margin-bottom:6px" @click="addOption()">+ Blank option</button>
        <template v-for="t in shownTemplates" :key="t.id">
          <div class="section-title" style="margin-top:18px">{{ t.name }}</div>
          <div class="list">
            <button v-for="o in t.options" :key="o.id" class="list-row" @click="addOption(o)">
              <span class="grow">
                <span style="font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--blue)">{{ o.tier }}</span>
                <strong style="display:block">{{ o.name }}</strong>
              </span>
              <span class="tabular" style="font-weight:700">{{ money(optionTotal(o)) }}</span>
            </button>
          </div>
        </template>
      </div>
    </div>

    <div v-if="confirmingZero" class="sheet-backdrop" @click.self="confirmingZero = false">
      <div class="sheet" role="alertdialog" aria-labelledby="zero-send-h" data-testid="zero-send-warning">
        <div class="grab" />
        <h2 id="zero-send-h">Send a $0 quote?</h2>
        <p>Every option on this quote totals $0. The customer will see a $0 estimate.</p>
        <button class="btn primary block" style="min-height:54px" data-testid="zero-send-confirm" @click="confirmZeroSend">Send anyway</button>
        <button class="btn block" style="margin-top:8px" @click="confirmingZero = false">Keep editing</button>
      </div>
    </div>

    <!-- Send sheet -->
    <div v-if="sending" class="sheet-backdrop" @click.self="sending = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Send quote</h2><button class="btn ghost sm" @click="sending = false">Cancel</button></div>
        <div class="link-state" :class="linkState">
          <template v-if="linkState === 'making'">Getting the link ready…</template>
          <template v-else-if="linkState === 'ready'"><UIcon name="i-lucide-circle-check" class="size-4 align-[-3px]" /> Link ready. You'll see when they open it, and they can approve and sign from it.</template>
          <template v-else-if="linkState === 'offline'">No signal: this link works, but you won't see when it's opened and they'll approve by text. Send again with signal for a tracked link.</template>
          <template v-else-if="linkState === 'error'">{{ linkErr }} <button class="btn sm" style="margin-left:6px" @click="prepareLink">Try again</button></template>
        </div>
        <!-- The exact link the buttons below send, so you can read it or open it yourself. -->
        <div v-if="linkUrl" class="link-box">
          <a :href="linkUrl" target="_blank" rel="noopener" class="link-text" data-testid="customer-link">{{ linkState === 'offline' ? `${linkUrl.slice(0, 48)}…` : linkUrl }}</a>
          <button class="btn sm" @click="copyLink">Copy</button>
        </div>
        <p class="muted" style="font-size:14px;margin:0 0 10px">{{ expired ? 'This quote has expired. The customer can’t approve it.' : `Customer can approve until ${validUntil}.` }}</p>
        <div class="list" :class="{ waiting: !linkUrl }">
          <button class="list-row" :disabled="!q.customer.phone || !linkUrl" @click="askConfirm('text')">
            <span class="ico"><UIcon name="i-lucide-message-square" class="size-5" /></span>
            <span class="grow"><strong>Text message</strong><div class="sub">{{ q.customer.phone || 'Add a mobile number first' }}</div></span>
            <UIcon name="i-lucide-chevron-right" class="chev size-5" />
          </button>
          <button class="list-row" :disabled="!q.customer.email || !linkUrl || emailing" @click="askConfirm('email')">
            <span class="ico"><UIcon name="i-lucide-mail" class="size-5" /></span>
            <span class="grow"><strong>{{ emailing ? 'Sending…' : 'Email' }}</strong><div class="sub">{{ q.customer.email || 'Add an email first' }}</div></span>
            <UIcon name="i-lucide-chevron-right" class="chev size-5" />
          </button>
          <button class="list-row" :disabled="!linkUrl" @click="shareLink">
            <span class="ico"><UIcon name="i-lucide-link" class="size-5" /></span>
            <span class="grow"><strong>Share or copy link</strong><div class="sub">WhatsApp, Messenger, anything</div></span>
            <UIcon name="i-lucide-chevron-right" class="chev size-5" />
          </button>
        </div>
      </div>
    </div>

    <!-- Confirm before anything is sent -->
    <div v-if="confirming" class="sheet-backdrop" @click.self="confirming = null">
      <div class="sheet" role="alertdialog" aria-labelledby="confirm-send-h" data-testid="confirm-send">
        <div class="grab" />
        <div class="sheet-head"><h2 id="confirm-send-h">{{ confirming === 'email' ? 'Email this quote?' : 'Text this quote?' }}</h2></div>
        <p style="margin:0 0 4px"><strong>{{ confirmTitle }}</strong> <span class="muted">#{{ q.number }}</span></p>
        <ul class="confirm-opts">
          <li v-for="o in confirmOptions" :key="o.id"><span>{{ o.tier ? `${o.tier} · ` : '' }}{{ o.name }}</span><strong>{{ o.total }}</strong></li>
        </ul>
        <template v-if="confirming === 'email'">
          <p class="muted" style="font-size:14px;margin:8px 0 6px">Sends to</p>
          <div class="chips" data-testid="recipient-chips">
            <span v-for="e in recipients" :key="e" class="chip-r">{{ e }}<button type="button" :aria-label="`Remove ${e}`" @click="removeRecipient(e)"><UIcon name="i-lucide-x" class="size-4" /></button></span>
          </div>
          <div class="add-row">
            <input v-model="recipientDraft" class="input" type="email" inputmode="email" autocapitalize="off" placeholder="Add another email" aria-label="Add another email" @keydown.enter.prevent="addRecipients" @input="recipientErr = ''">
            <button type="button" class="btn" style="min-height:44px;min-width:44px" @click="addRecipients">Add</button>
          </div>
          <p v-if="recipientErr" class="muted" style="color:var(--red,#b42318);font-size:14px;margin:6px 0 0" role="alert">{{ recipientErr }}</p>
        </template>
        <p v-else class="muted" style="font-size:14px;margin:8px 0 0">To {{ q.customer.phone }}</p>
        <button class="btn block primary" style="min-height:54px;margin-top:14px" data-testid="confirm-send-go" @click="confirmSend">Send</button>
        <button class="btn block" style="min-height:48px;margin-top:8px" @click="confirming = null">Cancel</button>
      </div>
    </div>

    <div v-if="confirmingDelete" class="sheet-backdrop" @click.self="confirmingDelete = false">
      <div class="sheet" role="alertdialog" aria-labelledby="delete-quote-h">
        <div class="grab" />
        <h2 id="delete-quote-h">Delete quote #{{ q.number }}?</h2>
        <p>The quote will move to Recently deleted. Signed agreements and completed work are not affected.</p>
        <button class="btn danger block" style="min-height:54px" @click="confirmRemove">Delete quote</button>
        <button class="btn block" style="margin-top:8px" @click="confirmingDelete = false">Keep quote</button>
      </div>
    </div>

    <div v-if="markingApproved" class="sheet-backdrop" @click.self="markingApproved = false">
      <div class="sheet" role="alertdialog" aria-labelledby="mark-approved-h">
        <div class="grab" />
        <h2 id="mark-approved-h">Mark quote #{{ q.number }} approved?</h2>
        <p>For when {{ q.customer.name.trim() || 'the customer' }} said yes without signing. It's recorded as marked approved by {{ myName }}, and one unscheduled job is created.</p>
        <template v-if="q.options.length > 1">
          <div class="section-title" style="margin-top:4px">Which option did they choose?</div>
          <div class="list" role="radiogroup" aria-label="Option they chose">
            <button v-for="o in q.options" :key="o.id" type="button" class="list-row mark-opt" role="radio" :aria-checked="markOptionId === o.id" :class="{ on: markOptionId === o.id }" @click="markOptionId = o.id">
              <span class="grow"><strong>{{ [o.tier, o.name].filter(Boolean).join(' · ') }}</strong><div v-if="o.warranty" class="sub">{{ o.warranty }}</div></span>
              <span class="tabular" style="font-weight:700">{{ money(optionTotal(o)) }}</span>
            </button>
          </div>
        </template>
        <p v-if="markExtras.length" class="muted" style="margin-top:12px">Includes the ticked extras: {{ markExtras.map((a) => a.name).join(', ') }}</p>
        <button type="button" class="btn primary block" style="min-height:54px;margin-top:12px" :disabled="!markOptionId" @click="confirmMarkApproved">{{ markOptionId ? `Mark approved · ${money(markTotal)}` : 'Pick an option' }}</button>
        <button type="button" class="btn block" style="margin-top:8px" @click="markingApproved = false">Cancel</button>
      </div>
    </div>

    <!-- More sheet -->
    <div v-if="more" class="sheet-backdrop" @click.self="more = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Quote #{{ q.number }}</h2><button class="btn ghost sm" @click="more = false">Done</button></div>
        <div class="list">
          <NuxtLink v-if="!job && (q.approval || q.status === 'approved')" :to="`/jobs/new?quote=${q.id}`" class="list-row"><span class="grow"><strong>Create job</strong><div class="sub">Customer, address, items and total come from this quote</div></span></NuxtLink>
          <button v-if="signed" class="list-row" :disabled="pdfBusy" @click="resendPdf"><span class="grow"><strong>Email signed copy again</strong><div class="sub">To the customer and the business email</div></span></button>
          <button class="list-row" @click="saveTemplate"><span class="grow"><strong>Save as template</strong><div class="sub">Reuse these options on future quotes</div></span></button>
          <button class="list-row" @click="dup"><span class="grow"><strong>Duplicate quote</strong><div class="sub">Same options, new customer</div></span></button>
          <button class="list-row" @click="remove"><span class="grow"><strong style="color:var(--red)">Delete quote</strong></span></button>
        </div>
      </div>
    </div>

    <CustomerPicker v-if="pickingCustomer" @pick="chooseCustomer" @new="newCustomerForQuote" @close="pickingCustomer = false" />
    <CatalogPicker v-if="addingExtra" title="Add optional extra" :allow-custom="can.manage" @pick="addExtra" @close="addingExtra = false" />
    <div v-if="toast" class="toast" style="bottom:calc(var(--safe-bottom) + 100px + var(--syncchip-h, 0px))">{{ toast }}</div>
  </div>
  <div v-else class="page empty"><h2>Quote not found</h2><NuxtLink to="/quotes" class="btn" style="margin-top:12px">Back to quotes</NuxtLink></div>
</template>

<style scoped>
.note-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 32px; }
.note-head label { font-weight: 600; font-size: var(--text-md); color: var(--ink-2); }
.status-card { margin: 4px 0 14px; padding: 14px 16px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 1px solid var(--line); display: grid; gap: 12px; min-width: 0; }
.st-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.st-head .valid-line { margin: 0; }
.stepper { list-style: none; margin: 0; padding: 0; display: flex; align-items: center; min-width: 0; }
.stepper li { display: flex; align-items: center; gap: 8px; flex: 1 1 0; min-width: 0; font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-3); }
.st-label { min-width: 0; overflow-wrap: anywhere; }
.stepper li:not(:last-child)::after { content: ''; flex: 1 1 0; min-width: 0; height: 2px; margin: 0 8px; border-radius: 2px; background: var(--line); }
.stepper li.done:not(:last-child)::after { background: var(--ui-primary); }
.stepper .dot { width: 22px; height: 22px; flex: 0 0 22px; border-radius: 50%; display: grid; place-items: center; border: 2px solid var(--line); background: var(--color-surface); color: #fff; }
.stepper li.done .dot { background: var(--ui-primary); border-color: var(--ui-primary); color: var(--ui-text-inverted); }
.stepper li.done, .stepper li.now { color: var(--ink); }
.stepper li.now .dot { border-color: var(--ui-primary); box-shadow: inset 0 0 0 4px var(--color-surface); background: var(--ui-primary); }
.stepper li.bad { color: var(--color-error); }
.stepper li.bad .dot { background: var(--color-error); border-color: var(--color-error); box-shadow: none; }
.st-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.st-actions :deep(.st-move) { min-height: 44px; min-width: 44px; }
.viewed { display: flex; align-items: center; gap: 10px; margin-top: 14px; padding: 12px 16px; border-radius: var(--qm-radius); background: var(--blue-soft); color: var(--blue); font-size: var(--text-body); }
.link-state { font-size: var(--text-md); line-height: 1.45; margin: 0 2px 12px; padding: 10px 12px; border-radius: var(--qm-radius-md); background: var(--color-surface-variant); color: var(--color-on-surface-variant); }
.link-state.ready { background: var(--color-success-container); color: var(--color-success); }
.link-state.offline { background: var(--gold-soft); color: var(--gold-ink); }
.link-state.error { background: var(--red-soft); color: var(--red); }
.waiting { opacity: .6; }
.saved-chip { display: inline-flex; align-items: center; gap: 4px; font-size: var(--qm-text-xs); font-weight: 700; color: var(--green); background: var(--green-soft); border-radius: var(--radius-full); padding: 4px 10px; }
.name-field { position: relative; }
.name-limit { display: block; margin: var(--space-1) 2px 0; color: var(--color-text-muted); font-size: var(--qm-text-xs); text-align: right; }
.suggest { position: absolute; left: 0; right: 0; top: 100%; margin-top: 4px; z-index: 15; background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius-md); box-shadow: var(--qm-shadow-lg); overflow: hidden; }
.suggest-h { font-size: var(--qm-text-xs); font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); padding: 8px 12px 4px; }
.suggest-row { display: grid; width: 100%; text-align: left; gap: 1px; padding: 10px 12px; min-height: 48px; background: none; border: 0; border-top: 1px solid var(--line-2); font-size: var(--text-body); }
.suggest-row:active { background: var(--blue-soft); }
.suggest-row .muted { font-size: var(--qm-text-sm); }
.confirm-opts { list-style: none; margin: 6px 0 0; padding: 0; }
.confirm-opts li { display: flex; justify-content: space-between; gap: 12px; padding: 8px 0; border-top: 1px solid var(--line-2); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
.chip-r { display: inline-flex; align-items: center; gap: 4px; padding: 4px 4px 4px 12px; min-height: 44px; border-radius: 999px; background: var(--blue-soft); color: var(--blue); font-weight: 600; overflow-wrap: anywhere; }
.chip-r button { min-width: 44px; min-height: 44px; display: grid; place-items: center; background: none; border: 0; color: inherit; }
.add-row { display: flex; gap: 8px; }
.add-row .input { flex: 1; min-width: 0; }
.autosave { font-size: var(--qm-text-sm); margin: 6px 4px 0; }
.section-title { text-transform: none; letter-spacing: 0; font-size: var(--qm-text-lg); font-weight: 600; color: var(--ink); }
.title-hint { font-size: var(--qm-text-sm); font-weight: 500; color: var(--ink-3); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip-btn {
  display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 14px; border-radius: var(--radius-full);
  border: 1px solid var(--line); background: var(--color-surface); color: var(--ink); font: inherit; font-size: var(--text-md); font-weight: 600;
}
.chip-btn[aria-checked="true"] { background: var(--color-secondary-container); border-color: var(--ui-primary); color: var(--ui-primary); }
.equip-field > span { font-weight: 600; font-size: var(--text-md); color: var(--ink-2); }
.add-row { color: var(--ui-primary); font-weight: 600; gap: 8px; }
.ab-count { font-size: var(--qm-text-xs); font-weight: 600; color: var(--ink-3); }
.ab-range { font-weight: 700; font-size: var(--qm-text-lg); color: var(--ink); }
.ab-btn { min-height: 50px; border-radius: var(--qm-radius-lg); }
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.opts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 440px), 1fr)); gap: 12px; align-items: start; }
.add-opt {
  min-height: 64px; border: 2px dashed var(--color-outline); border-radius: var(--qm-radius); background: transparent;
  color: var(--ui-primary); font-weight: 700; font-size: var(--text-body); display: flex; align-items: center; justify-content: center; gap: 8px;
}
.approved { margin-top: 14px; padding: 14px 16px; display: flex; align-items: center; gap: 12px; border-left: 5px solid var(--green); }
.celebrate-mark { position: relative; display: grid; place-items: center; flex: 0 0 36px; }
.approved img { height: 54px; }
.extra-price { width: 104px; text-align: right; font-weight: 700; padding-right: 4px; }
.mark-opt.on { background: var(--color-secondary-container); box-shadow: inset 4px 0 0 var(--color-secondary); }
.tick { flex: 0 0 36px; height: 36px; border-radius: 50%; background: var(--green); color: var(--color-on-primary); display: grid; place-items: center; font-weight: 900; }
.extra { gap: 6px; padding: 6px 8px 6px 10px; }
.ico { width: 36px; height: 36px; border-radius: var(--qm-radius-md); background: var(--bg); color: var(--ui-primary); display: grid; place-items: center; }
.chev { color: var(--ink-3); }
.topbar .back { padding-left: 0; padding-right: 8px; gap: 2px; }
.topbar h1 { white-space: normal; overflow: visible; text-overflow: unset; line-height: 1.2; }
/* At 375 the title was ellipsized beside Save and More (phone layout test). */
@media (max-width: 420px) {
  .more-word { display: none; }
}
.list-row:disabled { opacity: .45; }
.actionbar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 25;
  padding: 10px 16px calc(var(--safe-bottom) + 10px);
  padding-left: max(16px, env(safe-area-inset-left));
  padding-right: max(16px, env(safe-area-inset-right));
  background: var(--color-surface); /* solid: text showed through while scrolling */
  border-top: 1px solid var(--line);
  box-sizing: border-box;
}
.ab-inner { max-width: 1000px; margin: 0 auto; display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
@media (min-width: 1024px) {
  .actionbar { left: var(--sidebar-w, var(--sidebar-open-w)); }
}
:global(html[data-split-view]) .actionbar { left: calc(var(--sidebar-w, var(--sidebar-open-w)) + var(--split-list-w, 380px)); }
.ab-text { flex: 1 1 120px; min-width: 0; }
/* Phone width: Send and Present get their own row, inset from the screen edge. */
@media (max-width: 480px) {
  .ab-text { flex-basis: 100%; }
  .ab-btn { flex: 1 1 0; min-width: 0; }
}
.disabled { opacity: .4; pointer-events: none; }
.link-box { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; padding: 8px 8px 8px 12px; background: var(--bg); border: 1px solid var(--line); border-radius: var(--qm-radius-md); }
.link-text { flex: 1; min-width: 0; font-size: var(--text-md); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--blue); overflow-wrap: anywhere; }
.job-btn { margin-top: var(--space-2); min-height: 50px; border-radius: var(--qm-radius-lg); }
.valid-line { margin: -2px 4px 10px; font-size: var(--text-md); font-weight: 600; color: var(--color-on-surface-variant); }
.valid-line.expired { color: var(--color-error); }
.resend-warning { margin: 0 0 var(--space-3); align-items: center; }
.resend-warning .grow { flex: 1; }
.resend-sub { font-size: var(--qm-text-sm); font-weight: 500; }
.quote-problem { margin: 0 0 var(--space-3); }
</style>
