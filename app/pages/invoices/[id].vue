<script setup lang="ts">
import { itemsTotal } from '~/utils/helpers'
// Invoice made from a job. "Record payment" takes the full amount (partial
// payments are v2) and marks the invoice and its job Paid.
import { SENT_VIA, invoiceEventTime, invoiceSends, recordInvoiceSend } from '~/utils/invoiceTimeline'
import type { Payment, PaymentMethod } from '~/utils/types'
import { invoiceLabel, methodLabel, paidMethodsLabel, PAYMENT_METHODS } from '~/utils/jobs'
import { INVOICE_STATUS } from '~/utils/status'
import { activePaymentsOf, balanceOf, depositDue, isCardPayment, isVoided, payAmountFor, paidTotal, paymentKey, paymentProblem, paymentsOf, statusOf, stripePaymentDashboardUrl, VOID_REASON_MAX, VOID_REASONS, voidReasonProblem } from '~/utils/payments'
import { money } from '~/utils/helpers'
import { memberLabel } from '~/composables/useTeam'
import { termLabel, warrantyIdForJob } from '~/utils/warranty'
import { invoiceCustomer } from '~/utils/jobCustomer'
import { jobHasAssignee } from '~/utils/jobAssignees'

definePageMeta({ layout: 'default', compactTabs: false })
const route = useRoute()
const router = useRouter()
const { state, sync, recordPayment, voidPayment, deleteInvoice, commitSetDeposit, commitRemoveDeposit } = useStore()
const companyZone = useCompanyTimeZone()
const api = useApi()
const { can } = useSession()
const { session } = useSession()
const { members } = useTeam()
const toast = useAppToast()
const summary = useTemplateRef('summary')
useBarHeight(summary, '--invoice-summary-h')
const topbar = useTemplateRef('topbar')
useBarHeight(topbar, '--invoice-topbar-h')

// Return the store object itself: payments, deposits and send history mutate it
// in place. The stored status can lag for legacy rows (a $0 invoice saved as
// unpaid), so show the same derived status the invoice list uses.
// Techs collect payment, so they can open the invoice and see the balance due.
// Lifetime customer totals stay hidden elsewhere.
const inv = computed(() => {
  const found = state.invoices.find((i) => i.id === route.params.id)
  if (!found) return undefined
  // Office roles see every invoice. A tech sees the invoice for a job they are on.
  if (can.revenue) return found
  const linked = state.jobs.find((j) => j.id === found.jobId || j.invoiceId === found.id)
  // The invoice can land before the job row. tech_invoice_rows only returns
  // invoices for jobs this tech is on, so a missing job is not a refusal.
  if (!linked) return found
  if (!jobHasAssignee(linked, session.member?.userId ?? '')) return undefined
  return found
})
const officeInvoice = computed(() => can.revenue)
const invStatus = computed(() => inv.value ? statusOf(inv.value) : 'unpaid')
const job = computed(() => inv.value ? state.jobs.find((j) => j.id === inv.value!.jobId) : undefined)
/** The warranty record this invoice's job generated, and its one-line summary. */
const warrantyRecord = computed(() => inv.value ? state.warranties.find((r) => r.id === warrantyIdForJob(inv.value!.jobId)) : undefined)
const warrantySummary = computed(() => {
  const r = warrantyRecord.value
  if (!r) return ''
  return r.components.filter((c) => !c.supersededAt).map((c) =>
    c.coverage === 'none' ? `${c.label}: no warranty`
    : c.coverage === 'manufacturer' ? `${c.label}: manufacturer`
    : c.lifetime ? `${c.label}: lifetime`
    : `${c.label}: ${termLabel(c.termMonths)}`).join(' · ')
})
const equipment = computed(() => inv.value?.equipmentId ? state.equipment.find((e) => e.id === inv.value!.equipmentId) : undefined)
const fmt = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const payments = computed(() => inv.value ? paymentsOf(inv.value) : [])
const activePayments = computed(() => inv.value ? activePaymentsOf(inv.value) : [])
const paid = computed(() => inv.value ? paidTotal(inv.value) : 0)
const balance = computed(() => inv.value ? balanceOf(inv.value) : 0)
const depDue = computed(() => inv.value ? depositDue(inv.value) : 0)
// The money bar only exists on an unpaid invoice; reserve room for it only then.
const hasBar = computed(() => !!inv.value && invStatus.value !== 'paid')
const barPad = 'padding-bottom:calc(var(--tabbar-h, calc(var(--safe-bottom) + var(--tabbar))) + var(--actionbar-h, 96px) + 88px + var(--syncchip-h, 0px));scroll-padding-bottom:calc(var(--tabbar-h, calc(var(--safe-bottom) + var(--tabbar))) + var(--actionbar-h, 96px) + var(--syncchip-h, 0px) + 24px)'
// While a deposit is outstanding the bar asks for the deposit, not the whole balance.
const barAmount = computed(() => {
  const n = inv.value ? payAmountFor(inv.value) : 0
  return n ? money(n) : undefined
})
const paidBy = computed(() => paidMethodsLabel(activePayments.value.map((p) => p.method)))
const afterDeposit = computed(() => inv.value?.deposit && depDue.value > 0 ? Math.max(0, balance.value - depDue.value) : balance.value)
const recordedBy = computed(() => {
  const by = activePayments.value.at(-1)?.by
  if (!by) return ''
  if (by === 'stripe') return 'Stripe (paid online)'
  if (by === session.member?.userId) return 'you'
  const m = members.value.find((x) => x.userId === by)
  return m ? memberLabel(m) : 'a team member'
})
const METHOD_ICONS: Record<PaymentMethod, string> = {
  card: 'i-lucide-credit-card',
  cash: 'i-lucide-banknote',
  check: 'i-lucide-receipt-text',
  zelle: 'i-lucide-smartphone',
  venmo: 'i-lucide-smartphone',
}
// ---- record payment (deposit, part payment, or the rest)
const online = ref(true)
const updateOnline = () => { online.value = navigator.onLine }
const lookingUp = ref(false)
onMounted(() => {
  canSharePayLink.value = typeof navigator.share === 'function'
  updateOnline(); addEventListener('online', updateOnline); addEventListener('offline', updateOnline)
  // A tech can open an invoice the office just created, before this device has pulled it.
  if (!inv.value && navigator.onLine) {
    lookingUp.value = true
    void sync.run().finally(() => { lookingUp.value = false })
  }
})
onBeforeUnmount(() => { removeEventListener('online', updateOnline); removeEventListener('offline', updateOnline) })
const celebratePaid = ref(false)
watch(() => invStatus.value, (next, prev) => {
  if (next === 'paid' && prev && prev !== 'paid') celebratePaid.value = true
})
const paying = ref(route.query.pay === '1' && invStatus.value !== 'paid')
const method = ref<PaymentMethod | ''>('')
const amount = ref<number | string>(inv.value ? payAmountFor(inv.value) : 0)
const amountProblem = computed(() => inv.value ? paymentProblem(inv.value, Number(amount.value)) : 'Invoice unavailable.')
const canRecord = computed(() => !!method.value && !amountProblem.value && (method.value !== 'card' || online.value))
const error = ref('')
watch([method, amount], () => { error.value = '' })
watch(paying, (open) => {
  if (!open || !inv.value) return
  error.value = ''
  amount.value = payAmountFor(inv.value)
})
// ---- deposit requested on the invoice
const depositOpen = ref(false)
const depType = ref<'amount' | 'percent'>('amount')
const depValue = ref<number | string>('')
const depPreview = computed(() => {
  const v = Number(depValue.value)
  if (!Number.isFinite(v) || !inv.value) return 0
  return depType.value === 'percent' ? Math.min(inv.value.total, Math.round(inv.value.total * Math.min(100, Math.max(0, v))) / 100) : Math.min(inv.value.total, Math.max(0, Math.round(v * 100) / 100))
})
function openDeposit() {
  if (!inv.value) return
  depType.value = inv.value.deposit?.type ?? 'amount'
  depValue.value = inv.value.deposit?.value ?? ''
  depositOpen.value = true
}
const depositBusy = ref(false)
// Each deposit action takes a number. Only the newest may toast its result,
// so a slow earlier write can't announce itself after a later change.
let depositSeq = 0
async function saveDeposit() {
  if (!inv.value || !(depPreview.value > 0) || depositBusy.value) return
  depositBusy.value = true
  const seq = ++depositSeq
  try {
    const pending = commitSetDeposit(inv.value, depType.value, Number(depValue.value))
    // The deposit is applied locally at once, so confirm now instead of
    // waiting on the upload. A failed write replaces this with the error.
    const amount = inv.value.deposit?.amount
    depositOpen.value = false
    if (amount !== undefined) toast.show(`Deposit of ${money(amount)} requested`)
    const result = await pending
    if (result.message && seq === depositSeq) toast.show(result.message)
  } finally {
    depositBusy.value = false
  }
}
async function onRemoveDeposit() {
  if (!inv.value || depositBusy.value) return
  depositBusy.value = true
  const seq = ++depositSeq
  try {
    const pending = commitRemoveDeposit(inv.value)
    toast.show('Deposit removed')
    const result = await pending
    if (result.message && seq === depositSeq) toast.show(result.message)
  } finally {
    depositBusy.value = false
  }
}
// ---- customer pay link and email
const linkBusy = ref(false)
const payUrl = ref('')
const paySheet = ref(false)
const canSharePayLink = ref(false)
async function getLink() {
  if (payUrl.value) return payUrl.value
  await sync.run() // the server needs the invoice
  const r = await api<{ url: string }>('/api/invoices/link', 'POST', { orgId: session.member!.orgId, invoiceId: inv.value!.id })
  payUrl.value = r.url
  return r.url
}
/** Remember how and when the pay link went out (synced with the invoice). */
function markSent(via: 'email' | 'shared') {
  if (invStatus.value === 'paid') return // Receipts are separate from invoice delivery.
  recordInvoiceSend(inv.value!, via)
  void sync.run()
}
const sentInfo = computed(() => {
  const send = inv.value && invoiceSends(inv.value).at(-1)
  if (!send) return null
  return { ...SENT_VIA[send.via], when: invoiceEventTime(send.at, false, companyZone.value) }
})
async function copyPayLink() {
  linkBusy.value = true
  try {
    await getLink()
    paySheet.value = true
  } catch (e) { toast.show((e as Error).message) } finally { linkBusy.value = false }
}
function closePaySheet() {
  paySheet.value = false
}
async function copyPayLinkNow() {
  if (!payUrl.value || linkBusy.value) return
  linkBusy.value = true
  try {
    await navigator.clipboard.writeText(payUrl.value)
    toast.show('Pay link copied')
    markSent('shared')
    paySheet.value = false
  } catch { toast.show('Couldn’t copy. Press and hold the link instead.') } finally { linkBusy.value = false }
}
async function sharePayLinkNow() {
  if (!payUrl.value || linkBusy.value || !canSharePayLink.value) return
  linkBusy.value = true
  try {
    await navigator.share({ title: `Invoice ${invoiceLabel(inv.value!.number)}`, url: payUrl.value })
    markSent('shared')
    paySheet.value = false
  } catch { /* cancelled: not sent */ } finally { linkBusy.value = false }
}
async function emailInvoice() {
  linkBusy.value = true
  try {
    await sync.run()
    const r = await api<{ to: string, url: string }>('/api/invoices/email', 'POST', { orgId: session.member!.orgId, invoiceId: inv.value!.id })
    payUrl.value = r.url
    markSent('email')
    toast.show(`${invStatus.value === 'paid' ? 'Receipt' : 'Invoice'} emailed to ${r.to}`)
  } catch (e) { toast.show((e as Error).message) } finally { linkBusy.value = false }
}
const billTo = computed(() => inv.value ? invoiceCustomer(inv.value, job.value) : { name: '', phone: '', email: '', address: '' })
const hasEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billTo.value.email.trim()))

// Paid: ask first, in the app (browser pop-ups can be blocked, and then the
// tap silently did nothing).
const confirmingDelete = ref(false)
const deleteTitle = computed(() => invStatus.value === 'paid' ? 'Delete a paid invoice?' : invStatus.value === 'partial' ? 'Delete a part-paid invoice?' : 'Delete this invoice?')
function remove() {
  confirmingDelete.value = true
}
function doRemove() {
  confirmingDelete.value = false
  const i = inv.value!
  const jobId = i.jobId
  const undo = deleteInvoice(i.id)
  router.replace(state.jobs.some((j) => j.id === jobId) ? `/jobs/${jobId}` : '/jobs')
  toast.show(`Invoice ${invoiceLabel(i.number)} deleted`, { label: 'Undo', run: undo })
}
function pay() {
  const i = inv.value
  if (!i) return
  error.value = ''
  const a = Math.round(Number(amount.value) * 100) / 100
  if (!method.value) { error.value = 'Pick how they paid.'; return }
  if (method.value === 'card' && !online.value) { error.value = 'Card payments need a connection. Reconnect, or record cash or a check.'; return }
  const problem = paymentProblem(i, a)
  if (problem) { error.value = problem; return }
  recordPayment(i, method.value, a, session.member?.userId ?? '')
  paying.value = false
  toast.show(statusOf(i) === 'paid' ? `Paid in full · ${money(paidTotal(i))} by ${paidMethodsLabel(activePaymentsOf(i).map((p) => p.method))}` : `${money(a)} recorded by ${methodLabel(method.value)} · ${money(balanceOf(i))} still due`)
  if (route.query.pay) router.replace({ query: {} })
}

const paymentMenu = ref<Payment | null>(null)
const voidStep = ref<'reason' | 'confirm' | null>(null)
const voidReason = ref('')
const voidCustom = ref('')
const voidBusy = ref(false)
const voidError = ref('')
const chosenReason = computed(() => (voidReason.value === 'other' ? voidCustom.value : voidReason.value).trim())
const voidReasonOverLimit = computed(() => voidReason.value === 'other' && voidCustom.value.length > VOID_REASON_MAX)
const voidReasonLimitMessage = `Keep the reason to ${VOID_REASON_MAX} characters or fewer.`
function openPaymentMenu(p: Payment) {
  paymentMenu.value = p
  voidStep.value = null
  voidReason.value = ''
  voidCustom.value = ''
  voidError.value = ''
}
function closePaymentMenu() {
  paymentMenu.value = null
  voidStep.value = null
  voidBusy.value = false
  voidError.value = ''
}
function startVoid() {
  if (!paymentMenu.value || isCardPayment(paymentMenu.value) || isVoided(paymentMenu.value)) return
  voidStep.value = 'reason'
}
function continueVoid() {
  if (voidReasonOverLimit.value) { voidError.value = voidReasonLimitMessage; return }
  const problem = voidReasonProblem(chosenReason.value)
  if (problem) { voidError.value = problem; return }
  voidError.value = ''
  voidStep.value = 'confirm'
}
function onVoidReasonInput() {
  if (voidReasonOverLimit.value) {
    voidError.value = voidReasonLimitMessage
  } else if (voidError.value === voidReasonLimitMessage) {
    voidError.value = ''
  }
}
function confirmVoid() {
  const i = inv.value
  const p = paymentMenu.value
  if (!i || !p || voidBusy.value) return
  if (!can.manage) { voidError.value = 'Only an owner or admin can void a payment.'; return }
  voidBusy.value = true
  try {
    voidPayment(i, paymentKey(p), chosenReason.value, session.member?.userId ?? '')
    closePaymentMenu()
    toast.show(`Payment voided · ${money(balanceOf(i))} still due`)
    void sync.run()
  } catch (e) {
    voidError.value = (e as Error).message
    voidBusy.value = false
  }
}
function voidedByLabel(p: Payment) {
  const by = p.voidedBy
  if (!by) return ''
  if (by === session.member?.userId) return 'you'
  const m = members.value.find((x) => x.userId === by)
  return m ? memberLabel(m) : 'the office'
}
</script>

<template>
  <div v-if="inv">
    <header ref="topbar" class="topbar">
      <div class="side"><UButton variant="ghost" size="lg" icon="i-lucide-chevron-left" class="back-btn" @click="job ? router.push(`/jobs/${job.id}`) : router.back()">{{ job ? 'Job' : 'Back' }}</UButton></div>
      <h1>Invoice {{ invoiceLabel(inv.number) }}</h1>
      <div class="side end" />
    </header>
    <div class="page invoice-page" :style="hasBar ? barPad : 'padding-bottom:calc(max(var(--tabbar-h, 0px), var(--safe-bottom) + var(--tabbar)) + var(--space-8) + var(--syncchip-h, 0px) + 24px);scroll-padding-bottom:calc(max(var(--tabbar-h, 0px), var(--safe-bottom) + var(--tabbar)) + var(--syncchip-h, 0px) + 24px)'">
      <div class="card head">
        <div ref="summary" class="invoice-summary">
          <div class="row">
            <StatusBadge :status="INVOICE_STATUS[invStatus]" size="lg" data-testid="invoice-status" />
            <span class="spacer" />
            <span class="muted">{{ fmt(inv.createdAt) }}</span>
          </div>
          <div class="amount tabular" data-testid="invoice-total">{{ money(inv.total) }}</div>
        </div>
        <div v-if="invStatus === 'partial'" class="part-line" data-testid="balance">{{ money(paid) }} paid · <strong>{{ money(balance) }}</strong> still due</div>
        <div class="bill">
          <strong>{{ billTo.name }}</strong>
          <div v-if="inv.serviceAddress" class="muted">{{ inv.serviceAddress }}</div>
          <div v-if="equipment" class="muted">Equipment: {{ equipment.kind === 'door' ? 'Door' : 'Opener' }} · {{ [equipment.brand, equipment.model].filter(Boolean).join(' ') || 'Unnamed' }}<template v-if="equipment.size"> · {{ equipment.size }}</template></div>
          <div v-if="billTo.phone || billTo.email" class="muted">{{ [billTo.phone, billTo.email].filter(Boolean).join(' · ') }}</div>
          <NuxtLink v-if="job && officeInvoice" :to="`/jobs/${job.id}/edit`" class="muted" style="display:inline-block;margin-top:8px;min-height:44px">{{ billTo.name ? 'Change customer on the job' : 'Add a customer on the job' }}</NuxtLink>
        </div>
        <UButton v-if="officeInvoice && invStatus !== 'paid'" color="neutral" variant="outline" block size="xl" icon="i-lucide-piggy-bank" class="next" @click="openDeposit">{{ inv.deposit ? 'Change deposit' : 'Request deposit' }}</UButton>
        <!-- Same status the badge uses. A tech has no deposit button, so this must not be the v-else of that button. -->
        <div v-if="invStatus === 'paid'" class="paid-banner" data-testid="paid-banner">
          <div v-if="celebratePaid" class="celebrate-mark">
            <CelebrationBurst />
            <CheckDraw :size="36" />
          </div>
          <UIcon v-else name="i-lucide-badge-check" class="size-6" /> Paid in full · {{ money(paid) }}<template v-if="paidBy"> by {{ paidBy }}</template>
          <div class="paid-sub">{{ activePayments.length }} payment{{ activePayments.length === 1 ? '' : 's' }}<template v-if="recordedBy"> · last recorded by {{ recordedBy }}</template></div>
        </div>
      </div>

      <p v-if="inv.stripeDuplicates?.length" class="warn-box" role="alert" style="margin-top:12px">
        <UIcon name="i-lucide-triangle-alert" class="size-5 shrink-0" /><span>Paid twice: {{ inv.stripeDuplicates.length }} extra card payment{{ inv.stripeDuplicates.length > 1 ? 's' : '' }} came in through Stripe after this was already paid ({{ inv.stripeDuplicates.map((d) => money(d.amount)).join(', ') }}). Refund it in the Stripe dashboard.</span>
      </p>

      <div v-if="warrantyRecord" class="list" style="margin-top:12px">
        <NuxtLink :to="`/warranties/${warrantyRecord.id}`" class="list-row">
          <span class="grow"><strong>Warranty</strong><div class="sub">{{ warrantySummary }}</div></span>
          <span class="chev">›</span>
        </NuxtLink>
      </div>

      <InvoiceTimeline :quick-bill="job?.source === 'quick-bill'" :invoice="inv" />

      <UButton v-if="hasBar" block size="xl" icon="i-lucide-credit-card" :disabled="!online" :to="{ path: '/charge', query: { invoice: inv.id } }">Charge card</UButton>
      <p v-if="hasBar" class="muted mt-2">{{ online ? 'Enter a card securely with Stripe. Record payment only logs money already collected.' : 'Reconnect to charge a card.' }}</p>
      <div class="section-title" data-testid="payments-heading">Payments <span class="count">{{ payments.length }}</span></div>
      <div class="list payments-list">
        <div v-if="inv.deposit" class="list-row">
          <span class="grow"><strong>Deposit requested</strong><div class="sub dep-sub">{{ inv.deposit.type === 'percent' ? `${inv.deposit.value}% of the total` : 'Fixed amount' }} · {{ depDue > 0 ? `${money(depDue)} still to collect` : 'collected' }}</div></span>
          <span class="tabular" style="font-weight:700">{{ money(inv.deposit.amount) }}</span>
          <UButton v-if="officeInvoice" color="error" variant="ghost" size="sm" class="min-h-[44px]" style="margin-left:6px" :disabled="depositBusy" @click="onRemoveDeposit">Remove</UButton>
        </div>
        <div v-for="p in payments" :key="p.id || p.at" class="list-row payment-row" :class="{ voided: isVoided(p) }" :data-testid="isVoided(p) ? 'voided-payment' : 'payment-row'">
          <span class="grow">
            <strong>{{ methodLabel(p.method) }}</strong>
            <span v-if="isVoided(p)" class="void-label">Voided</span>
            <div class="sub pay-line">{{ fmt(p.at) }}<template v-if="p.by === 'stripe'"> · online</template></div>
            <div v-if="isVoided(p)" class="sub pay-line void-audit">{{ p.voidReason || 'Voided' }}<template v-if="p.voidedAt"> · {{ fmt(p.voidedAt) }}</template><template v-if="voidedByLabel(p)"> · {{ voidedByLabel(p) }}</template></div>
          </span>
          <span class="tabular pay-amount">{{ money(p.amount) }}</span>
          <UButton v-if="can.manage && !isVoided(p)" variant="ghost" color="neutral" icon="i-lucide-ellipsis" :aria-label="`Actions for ${methodLabel(p.method)} payment`" class="pay-more min-h-[44px] min-w-[44px] justify-center" :data-testid="`payment-menu-${p.id || p.at}`" @click="openPaymentMenu(p)" />
        </div>
        <div v-if="!payments.length" class="list-row muted">No payments yet</div>
        <div v-if="invStatus !== 'paid'" class="list-row balance-row">
          <span class="grow"><strong>{{ inv.deposit && depDue > 0 ? 'After deposit' : 'Balance due' }}</strong><div v-if="inv.deposit && depDue > 0" class="sub">{{ money(balance) }} − {{ money(depDue) }} deposit</div></span>
          <strong class="tabular" data-testid="balance-row">{{ money(afterDeposit) }}</strong>
        </div>
      </div>

      <div v-if="officeInvoice" class="section-title">Send to customer</div>
      <div v-if="officeInvoice" class="list">
        <button class="list-row" :disabled="linkBusy || !hasEmail" @click="emailInvoice">
          <span class="ico"><UIcon name="i-lucide-mail" class="size-5" /></span>
          <span class="grow"><strong>{{ invStatus === 'paid' ? 'Email receipt' : 'Email invoice with Pay button' }}</strong><div class="sub email-sub">{{ hasEmail ? billTo.email : 'Add the customer’s email on the job first' }}</div></span>
        </button>
        <button class="list-row" :disabled="linkBusy" @click="copyPayLink">
          <span class="ico"><UIcon name="i-lucide-link" class="size-5" /></span>
          <span class="grow"><strong>Share or copy pay link</strong><div class="sub pay-sub">{{ payUrl || 'A page where the customer can view this invoice, no account' }}</div></span>
        </button>
        <div v-if="invStatus !== 'paid'" class="list-row send-status" data-testid="send-status">
          <span class="ico"><UIcon :name="sentInfo ? sentInfo.icon : 'i-lucide-circle-dashed'" class="size-5" /></span>
          <span class="grow"><strong>{{ sentInfo ? `${sentInfo.label} · ${sentInfo.when}` : 'Not sent yet' }}</strong></span>
          <span class="inv-state"><UIcon :name="INVOICE_STATUS[invStatus].icon" class="size-4" /> {{ invStatus === 'unpaid' ? 'Due' : INVOICE_STATUS[invStatus].label }}</span>
        </div>
      </div>
      <div class="section-title">Items</div>
      <div class="list">
        <div v-if="inv.description" class="list-row muted" style="white-space:pre-line">{{ inv.description }}</div>
        <div v-for="it in inv.items" :key="it.id" class="list-row">
          <span class="grow">{{ it.name }}<span v-if="it.qty !== 1" class="muted"> × {{ it.qty }}</span></span>
          <span class="tabular" data-testid="invoice-line-amount">{{ money(itemsTotal([it])) }}</span>
        </div>
        <div class="list-row total-row"><strong class="grow">Total</strong><strong class="tabular">{{ money(inv.total) }}</strong></div>
      </div>
      <UButton v-if="can.manage" color="error" variant="outline" size="lg" icon="i-lucide-trash-2" class="del-btn" @click="remove">Delete invoice</UButton>
      <p v-if="can.manage" class="muted" style="font-size:13px;margin:6px 4px 0;text-align:center">For mistakes and tests. The job goes back to Completed.</p>
    </div>

    <MoneyBar v-if="hasBar" label="Record payment" :caption="depDue > 0 ? 'Deposit due' : undefined" :amount="barAmount" @click="paying = true" />

    <div v-if="confirmingDelete" class="sheet-backdrop" @click.self="confirmingDelete = false">
      <div class="sheet" role="alertdialog" aria-labelledby="del-h">
        <div class="grab" />
        <h2 id="del-h" style="font-size:21px;margin:4px 0 8px">{{ deleteTitle }}</h2>
        <p style="margin:0 0 16px;color:var(--ink-2)">
          <template v-if="invStatus === 'paid'">{{ invoiceLabel(inv.number) }} was paid {{ money(paid) }}{{ inv.payment?.method === 'card' ? ' by card through Stripe' : '' }}. Deleting removes it from Paid this month and puts the job back to Completed.{{ inv.payment?.method === 'card' ? ' It doesn’t refund the customer; do that in Stripe.' : '' }}</template>
          <template v-else-if="invStatus === 'partial'">{{ invoiceLabel(inv.number) }} has {{ money(paid) }} recorded and {{ money(balance) }} still due. Deleting removes those payments from reports and puts the job back to Completed.</template>
          <template v-else>{{ invoiceLabel(inv.number) }} will be removed and its job will return to Completed.</template>
        </p>
        <UButton color="error" block size="xl" class="sheet-cta" @click="doRemove">Delete invoice</UButton>
        <UButton variant="soft" color="neutral" block size="xl" class="sheet-cta" style="margin-top:8px" @click="confirmingDelete = false">Keep it</UButton>
      </div>
    </div>
    <div v-if="depositOpen" class="sheet-backdrop" @click.self="depositOpen = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Request a deposit</h2><UButton variant="ghost" @click="depositOpen = false">Cancel</UButton></div>
        <div class="pills" role="group" aria-label="Deposit type">
          <button :class="{ on: depType === 'amount' }" style="text-transform:none" @click="depType = 'amount'">Dollar amount</button>
          <button :class="{ on: depType === 'percent' }" style="text-transform:none" @click="depType = 'percent'">Percentage</button>
        </div>
        <label class="field" style="margin-top:12px"><span>{{ depType === 'percent' ? 'Percent of the total' : 'Amount' }}</span>
          <input v-model="depValue" class="input amount-in tabular" type="number" inputmode="decimal" min="0" step="0.01" :placeholder="depType === 'percent' ? '50' : '500'" aria-label="Deposit value">
        </label>
        <p class="muted" style="margin:8px 2px 0">Asks for {{ money(depPreview) }} of {{ money(inv.total) }}. It’s part of the total, not extra.</p>
        <UButton color="primary" block size="xl" class="next" style="margin-top:16px" :disabled="!(depPreview > 0) || depositBusy" @click="saveDeposit">Save deposit</UButton>
      </div>
    </div>
    <div v-if="paymentMenu" class="sheet-backdrop" @click.self="closePaymentMenu">
      <div class="sheet" role="dialog" :aria-labelledby="voidStep ? 'void-h' : 'pay-menu-h'">
        <div class="grab" />
        <template v-if="!voidStep">
          <div class="sheet-head"><h2 id="pay-menu-h">{{ methodLabel(paymentMenu.method) }} · {{ money(paymentMenu.amount) }}</h2><UButton variant="ghost" @click="closePaymentMenu">Close</UButton></div>
          <p class="muted" style="margin:0 0 12px">{{ fmt(paymentMenu.at) }}</p>
          <template v-if="isCardPayment(paymentMenu)">
            <p class="warn-box" role="status"><UIcon name="i-lucide-credit-card" class="size-5 shrink-0" /><span>Card payments are refunded in Stripe.</span></p>
            <a v-if="stripePaymentDashboardUrl(paymentMenu)" :href="stripePaymentDashboardUrl(paymentMenu)!" target="_blank" rel="noopener noreferrer" class="btn stripe-link">Open payment in Stripe</a>
          </template>
          <UButton v-else color="neutral" variant="outline" block size="xl" class="sheet-cta" data-testid="void-payment" @click="startVoid">Void payment</UButton>
        </template>
        <template v-else-if="voidStep === 'reason'">
          <div class="sheet-head"><h2 id="void-h">Why void this payment?</h2><UButton variant="ghost" @click="closePaymentMenu">Cancel</UButton></div>
          <div class="pills" role="group" aria-label="Void reason">
            <button v-for="reason in VOID_REASONS" :key="reason" type="button" :class="{ on: voidReason === reason }" style="text-transform:none" @click="voidReason = reason; voidError = ''">{{ reason }}</button>
            <button type="button" :class="{ on: voidReason === 'other' }" style="text-transform:none" @click="voidReason = 'other'; voidError = ''">Other</button>
          </div>
          <label v-if="voidReason === 'other'" class="field" style="margin-top:12px"><span>Reason</span>
            <input v-model="voidCustom" class="input" aria-label="Void reason" placeholder="Short reason" :aria-invalid="voidReasonOverLimit || voidError ? 'true' : undefined" aria-describedby="void-reason-count" @input="onVoidReasonInput">
            <small id="void-reason-count" class="reason-count" :class="{ over: voidReasonOverLimit }" role="status">{{ voidCustom.length }}/{{ VOID_REASON_MAX }}</small>
          </label>
          <p v-if="voidError || voidReasonOverLimit" class="err" role="alert">{{ voidReasonOverLimit ? voidReasonLimitMessage : voidError }}</p>
          <UButton color="primary" block size="xl" class="sheet-cta" style="margin-top:16px" data-testid="void-continue" :disabled="voidReasonOverLimit" @click="continueVoid">Continue</UButton>
        </template>
        <template v-else>
          <div class="sheet-head"><h2 id="void-h">Void this payment?</h2><UButton variant="ghost" @click="closePaymentMenu">Cancel</UButton></div>
          <p style="margin:0 0 8px;color:var(--ink-2)">This keeps the payment in history and takes it off the paid total.</p>
          <dl class="void-confirm">
            <div><dt>Amount</dt><dd>{{ money(paymentMenu.amount) }}</dd></div>
            <div><dt>Method</dt><dd>{{ methodLabel(paymentMenu.method) }}</dd></div>
            <div><dt>Date</dt><dd>{{ fmt(paymentMenu.at) }}</dd></div>
            <div><dt>Reason</dt><dd>{{ chosenReason }}</dd></div>
          </dl>
          <p v-if="voidError" class="err" role="alert">{{ voidError }}</p>
          <UButton color="primary" block size="xl" class="sheet-cta" data-testid="void-confirm" :disabled="voidBusy || voidReasonOverLimit" @click="confirmVoid">Void payment</UButton>
        </template>
      </div>
    </div>
    <div v-if="paySheet" class="sheet-backdrop" @click.self="closePaySheet">
      <div class="sheet pay-link-sheet" role="dialog" aria-labelledby="pay-link-h" data-testid="pay-link-sheet">
        <div class="grab" />
        <div class="sheet-head"><h2 id="pay-link-h">Share or copy pay link</h2><UButton variant="ghost" @click="closePaySheet">Close</UButton></div>
        <p class="pay-link-url" data-testid="pay-link-url">{{ payUrl }}</p>
        <p class="muted" style="margin:0 0 12px">Copy or share the link to mark this invoice sent.</p>
        <UButton color="primary" block size="xl" class="sheet-cta" data-testid="copy-pay-link" @click="copyPayLinkNow">Copy link</UButton>
        <UButton v-if="canSharePayLink" color="neutral" variant="outline" block size="xl" class="sheet-cta" style="margin-top:8px" data-testid="share-pay-link" @click="sharePayLinkNow">Share link</UButton>
      </div>
    </div>
    <div v-if="paying" class="sheet-backdrop" @click.self="paying = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Record payment</h2><UButton variant="ghost" @click="paying = false">Cancel</UButton></div>
        <div class="field"><span>How did they pay?</span>
          <div class="methods" role="radiogroup" aria-label="Payment method">
            <button v-for="m in PAYMENT_METHODS" :key="m.id" type="button" role="radio" :aria-checked="method === m.id" class="method" :class="{ on: method === m.id }" @click="method = m.id"><UIcon :name="METHOD_ICONS[m.id]" class="size-6" />{{ m.label }}</button>
          </div>
        </div>
        <div v-if="depDue > 0 || paid > 0" class="quick">
          <UButton v-if="depDue > 0" variant="soft" color="secondary" @click="amount = depDue">Deposit due {{ money(depDue) }}</UButton>
          <UButton variant="soft" color="secondary" @click="amount = balance">Full balance {{ money(balance) }}</UButton>
        </div>
        <label class="field" style="margin-top:14px"><span>Amount (balance {{ money(balance) }})</span><input v-model="amount" class="input amount-in tabular" type="number" inputmode="decimal" step="0.01" min="0" :max="balance" aria-label="Amount"></label>
        <p class="muted" style="font-size:14px;margin:6px 2px 0">Deposits and part payments are fine. The invoice is Paid once the balance reaches zero.</p>
        <p v-if="!online" class="warn-box" role="status" style="margin-top:10px"><UIcon name="i-lucide-wifi-off" class="size-5 shrink-0" /><span>Card payments need a connection. Cash and checks can be recorded offline and will sync.</span></p>
        <p v-if="error || amountProblem" class="err" role="alert">{{ error || amountProblem }}</p>
        <UButton color="success" block size="xl" class="next" style="margin-top:16px" :disabled="!canRecord" @click="pay">Record {{ money(Number(amount) || 0) }}</UButton>
      </div>
    </div>
  </div>
  <div v-else-if="lookingUp" class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <p class="muted" role="status">Loading invoice…</p>
  </div>
  <div v-else class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <EmptyState icon="i-lucide-search-x" title="Invoice not found">
      It may have been deleted, or the link is wrong.
      <template #action><UButton to="/jobs" size="xl" icon="i-lucide-chevron-left">Back to jobs</UButton></template>
    </EmptyState>
  </div>
</template>

<style scoped>
.send-status { min-height: 52px; flex-wrap: wrap; row-gap: 4px; }
.send-status .grow { min-width: 0; font-size: 14px; }
.list-row .pay-sub, .list-row .dep-sub, .list-row .email-sub, .list-row .pay-line { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; min-width: 0; }
.payment-row { align-items: flex-start; min-width: 0; }
.payment-row .grow { min-width: 0; overflow-wrap: anywhere; }
.payment-row .pay-amount { font-weight: 700; margin-top: 2px; }
.payment-row.voided { opacity: .72; }
.payment-row.voided .pay-amount, .payment-row.voided strong { text-decoration: line-through; color: var(--ink-2); }
.void-label { display: inline-block; margin-left: 8px; font-size: 12px; font-weight: 800; letter-spacing: .02em; color: var(--ink-2); }
.void-audit { margin-top: 2px; overflow-wrap: anywhere; word-break: break-word; }
.pay-more { margin-left: 4px; flex: 0 0 44px; }
.void-confirm { display: grid; gap: 8px; margin: 12px 0 0; }
.void-confirm div { display: flex; justify-content: space-between; gap: 12px; min-width: 0; }
.void-confirm dt { color: var(--ink-2); flex: 0 0 auto; }
.void-confirm dd { margin: 0; min-width: 0; flex: 1; font-weight: 700; text-align: right; overflow-wrap: anywhere; word-break: break-word; }
.reason-count { display: block; margin: 6px 2px 0; color: var(--ink-2); font-size: 13px; text-align: right; }
.reason-count.over { color: var(--red); font-weight: 700; }
.pay-link-url { margin: 0 0 8px; overflow-wrap: anywhere; font-size: 14px; color: var(--ink-2); }
.pay-link-sheet { padding-bottom: calc(var(--safe-bottom) + var(--actionbar-h, 0px) + 18px); }
.stripe-link { display: flex; align-items: center; justify-content: center; min-height: 54px; margin-top: 12px; font-weight: 800; }
.inv-state { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; font-weight: 700; font-size: 13px; flex-shrink: 0; margin-left: auto; }
@media (max-width: 430px) {
  .send-status { padding-right: 4px; }
}
.head { padding: 18px; margin-top: 4px; }
.back-btn { padding-left: 4px; }
.amount { font-size: var(--text-display); font-weight: 800; letter-spacing: -.02em; color: var(--ink); font-variant-numeric: tabular-nums; margin: 12px 0 6px; }
.bill { display: grid; gap: 2px; margin-bottom: 16px; min-width: 0; }
.bill strong, .bill .muted { overflow-wrap: anywhere; }
.next { min-height: 56px; font-size: var(--qm-text-lg); font-weight: 800; border-radius: var(--qm-radius-lg); }
.sheet-cta { min-height: 54px; }
.del-btn { margin-top: 28px; min-height: 44px; }
.paid-banner { padding: 16px; border-radius: var(--qm-radius-lg); background: var(--green-soft); color: var(--green); font-size: var(--qm-text-xl); font-weight: 800; text-align: center; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; }
.celebrate-mark { position: relative; display: grid; place-items: center; }
.paid-banner .paid-sub { flex: 1 0 100%; }
.paid-sub { font-size: var(--text-md); font-weight: 600; margin-top: 4px; }
.methods { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; }
.method { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; min-height: 60px; border-radius: var(--qm-radius-lg); border: 2px solid var(--line); background: var(--color-surface); font-size: var(--qm-text-lg); font-weight: 700; color: var(--ink-2); }
.method.on { border-color: var(--green); background: var(--green-soft); color: var(--green); }
.amount-in { font-size: var(--qm-text-2xl); font-weight: 700; }
.part-line { font-size: var(--qm-text-lg); margin: -4px 0 12px; color: var(--ink-2); }
.part-line strong { color: var(--gold-ink); }
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.balance-row { background: var(--bg); font-size: var(--qm-text-lg); }
/* The sync banner floats above the payment bar. Keep the invoice scrollport
   above both, so Payments and line items never sit under the banner. */
.invoice-page {
  min-width: 0;
  max-height: calc(100dvh - var(--update-h, 0px) - var(--invoice-topbar-h, 72px) - var(--actionbar-h, 0px) - var(--syncchip-h, 0px) - 12px);
  overflow-y: auto;
  scroll-padding-bottom: calc(var(--syncchip-h, 0px) + 24px);
  padding-bottom: calc(var(--space-8) + 24px);
}
.payments-list { scroll-margin-bottom: 16px; }
.quick { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
.err { color: var(--red); font-weight: 600; margin: 10px 2px 0; }
.total-row { background: var(--bg); font-size: var(--qm-text-lg); }
.ico { width: 36px; height: 36px; border-radius: var(--qm-radius-md); background: var(--bg); display: grid; place-items: center; color: var(--blue); flex: 0 0 36px; }
.list-row:disabled { opacity: .45; }
</style>
