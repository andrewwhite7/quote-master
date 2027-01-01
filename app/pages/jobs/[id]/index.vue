<script setup lang="ts">
import { finishedMailRevision, sendJobFinishedNotifications } from '~/utils/jobFinishedNotify'
import { formatCompanyDateTime, formatCompanyMonthDayTime } from '../../../../shared/utils/companyTime'
import { readNotificationSettings } from '../../../../shared/utils/customerNotifications'
import { confirmationDetail, confirmationLabel } from '~/utils/jobs'
import { confirmationMessage } from '~/composables/useJobs'
import { canSendScheduleConfirmation, scheduleAssigneeProblem, techMayOpenSchedule } from '~/utils/scheduleSheet'
import { formatJobAssignees, jobHasAssignee } from '~/utils/jobAssignees'
import { techMaySeeJobLinkedInvoice } from '~/utils/jobLinkedInvoice'
// The job screen. Made for a driveway: the next step is one big button.
import { navigateUrl } from '~/utils/myDay'
import { callUrl, textUrl } from '~/utils/phone'
import type { ConfirmationResult, Job, JobStatus } from '~/utils/types'
import { applyJobStatus, closedDaysOf, dayLabel, formatArrivalWindow, invoiceLabel, isClosedDay, isImportedCompleted, JOB_FLOW, jobDisplayTotal, jobHistorical, scheduledLabel, weekdayName } from '~/utils/jobs'
import { depositFactFromInvoice } from '~/utils/estimatePresent'
import { reconcile } from '~/utils/sync'
import { INVOICE_STATUS, JOB_STATUS, jobStatus } from '~/utils/status'
import { balanceOf, depositDue, statusOf } from '~/utils/payments'
import { money } from '~/utils/helpers'
import { currentCoverageForEquipment, warrantyIdForJob } from '~/utils/warranty'
import { JOB_CUSTOMER_REQUIRED, jobHasCustomer } from '~/utils/jobCustomer'
import { JOB_LINE_ITEMS_REQUIRED, jobHasLineItems } from '~/utils/jobInvoice'
import { fitTextarea } from '~/utils/autoGrow'

definePageMeta({ layout: 'default', compactTabs: false })
const route = useRoute()
const router = useRouter()
const { state, sync, invoiceJob, deleteJob, ensureWarrantiesForJob } = useStore()
const companyZone = useCompanyTimeZone()
const { can, session } = useSession()
const { sendConfirmation, requestConfirmation, deliverRequested } = useJobs()
const toast = useAppToast()
const api = useApi()

const job = computed(() => state.jobs.find((j) => j.id === route.params.id))
const scheduleChipLabel = computed(() => {
  const j = job.value
  if (!j?.scheduledDate) return 'Not scheduled'
  const window = formatArrivalWindow(j.arrivalWindow)
  return window ? `${dayLabel(j.scheduledDate)}, ${window}` : dayLabel(j.scheduledDate)
})
const invoice = computed(() => job.value?.invoiceId ? state.invoices.find((i) => i.id === job.value!.invoiceId) : undefined)
// Same rule as "View invoice & charge card": office roles, or a tech on this job.
const techLinkedInvoice = computed(() => !can.revenue && techMaySeeJobLinkedInvoice(job.value, session.member?.userId ?? ''))
const showLinkedInvoice = computed(() => can.revenue ? !!invoice.value : techLinkedInvoice.value)
const techInvoice = ref<{ number: number, status: 'partial' | 'unpaid' | 'paid' }>()
watch([techLinkedInvoice, () => job.value?.id, () => session.member?.orgId], async ([may, jobId, orgId]) => {
  techInvoice.value = undefined
  if (!may || !jobId || !orgId) return
  try {
    const info = await api<{ number: number, status: 'partial' | 'unpaid' | 'paid' }>('/api/invoices/charge', 'POST', { orgId, jobId, action: 'status' })
    if (job.value?.id === jobId) techInvoice.value = { number: info.number, status: info.status }
  } catch { /* Offline or refused: still show the invoice row, without a number. */ }
}, { immediate: true })
const equipment = computed(() => job.value?.equipmentId ? state.equipment.find((e) => e.id === job.value!.equipmentId) : undefined)
const quote = computed(() => job.value?.quoteId ? state.quotes.find((q) => q.id === job.value!.quoteId) : undefined)
/** Deposit the estimate asked for, read from the record (the invoice made from the quote), never recomputed. */
const depositFact = computed(() => {
  const qid = job.value?.quoteId
  const inv = invoice.value ?? (qid ? state.invoices.find((i) => i.quoteId === qid) : undefined)
  return inv ? depositFactFromInvoice(inv) : null
})
const unscheduled = computed(() => !!job.value && job.value.status === 'scheduled' && !job.value.scheduledDate)
// A tech may open the sheet only for a job tech_upsert_job would accept.
const maySchedule = computed(() => {
  const j = job.value
  if (!j || j.status === 'cancelled' || j.status === 'paid') return false
  return techMayOpenSchedule(session.member?.role, session.member?.userId ?? '', j)
})

// ---- schedule sheet (#95): date, window, assignee, without /edit
const scheduling = ref(false)
function openSchedule() {
  if (maySchedule.value) scheduling.value = true
}
async function queueConfirmation(jobId: string) {
  // Recorded on the job first: offline or still saving, it goes out after the next sync, once.
  requestConfirmation(jobId)
  const r = await deliverRequested(jobId)
  if (r.status === 'sent' || r.status === 'redirected' || r.status === 'skipped') toast.show(`Scheduled · ${confirmationMessage(r)}`)
  else if (r.status === 'queued') toast.show('Scheduled · confirmation will send when the job has synced')
  else if (r.status === 'failed') toast.show(`Scheduled · ${r.message}`)
  else if (r.status === 'none') {
    const job = state.jobs.find((x) => x.id === jobId)
    toast.show(job?.confirmation ? confirmationMessage(job.confirmation as ConfirmationResult) : 'Could not send the confirmation email')
  }
}
function bookedAutoSend() {
  return readNotificationSettings(state.settings).notifyJobBooked
}
async function onScheduled(next: Job, opts: { sendConfirmation: boolean }) {
  scheduling.value = false
  const j = job.value
  if (!j) return
  const firstSchedule = !j.scheduledDate
  const problem = scheduleAssigneeProblem(session.member?.role, session.member?.userId ?? '', j, next)
  if (problem) { toast.show(problem); return }
  // Update in place: this screen holds a reference to the stored object, so the
  // existing store watch persists it and the sync queue uploads it.
  reconcile(j as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>)
  const auto = firstSchedule && bookedAutoSend() && canSendScheduleConfirmation(j.customer.email)
  if (opts.sendConfirmation || auto) {
    toast.show(`Scheduled · ${scheduledLabel(j)}`)
    await queueConfirmation(j.id)
    return
  }
  if (canSendScheduleConfirmation(j.customer.email)) {
    toast.show(`Scheduled · ${scheduledLabel(j)}`, { label: 'Send confirmation email', run: () => { void queueConfirmation(j.id) } })
    return
  }
  toast.show(`Scheduled · ${scheduledLabel(j)}`)
}
const total = computed(() => job.value ? jobDisplayTotal(job.value) : 0)
const historical = computed(() => jobHistorical(job.value))
const tel = computed(() => job.value ? callUrl(job.value.customer?.phone) : '')
/** This job's own warranty record, once the work is completed. */
const warrantyRecord = computed(() => job.value ? state.warranties.find((r) => r.id === warrantyIdForJob(job.value!.id)) : undefined)
/** Coverage from earlier jobs on this same door — what a tech in the driveway needs before charging for a part. */
const existingCoverage = computed(() => {
  const j = job.value
  if (!j?.equipmentId || (j.status !== 'scheduled' && j.status !== 'in_progress')) return []
  return currentCoverageForEquipment(state.warranties.filter((r) => r.jobId !== j.id), j.equipmentId)
})
const mapUrl = computed(() => navigateUrl(job.value?.serviceAddress || ''))
/** Closed-day warning, in the company's own name (settings), never a hard-coded one. */
const onClosedDay = computed(() => !!job.value && isClosedDay(job.value.scheduledDate, closedDaysOf(state.settings)))
const closedNote = computed(() => {
  const day = job.value ? weekdayName(job.value.scheduledDate) : ''
  const name = state.settings.businessName
  return name ? `This is a ${day}. ${name} is closed on ${day}s.` : `This is a ${day}. We are closed on ${day}s.`
})

function needCustomer() {
  if (job.value && jobHasCustomer(job.value)) return false
  toast.show(JOB_CUSTOMER_REQUIRED)
  return true
}
function setStatus(s: JobStatus) {
  if (!job.value) return
  if (s === 'completed' && needCustomer()) return
  applyJobStatus(job.value, s)
  if (s === 'completed') ensureWarrantiesForJob(job.value)
}
const invoicing = ref(false)
const notesField = ref<HTMLTextAreaElement>()
function growNotes(el: EventTarget | HTMLTextAreaElement | null | undefined = notesField.value) {
  fitTextarea(el)
}
function setJobNotes(value: string) {
  if (!job.value) return
  job.value.notes = value
  job.value.updatedAt = new Date().toISOString()
  void nextTick(() => growNotes())
}
watch(() => job.value?.notes, () => { void nextTick(() => growNotes()) }, { immediate: true, flush: 'post' })
onMounted(() => {
  growNotes()
  void document.fonts?.ready.then(() => growNotes())
})
function completeAndInvoice() {
  if (invoicing.value) return
  if (needCustomer()) return
  if (job.value && !job.value.invoiceId && !jobHasLineItems(job.value)) {
    toast.show(JOB_LINE_ITEMS_REQUIRED)
    return
  }
  invoicing.value = true
  let inv
  try { inv = invoiceJob(job.value!) } catch (e) { invoicing.value = false; toast.show((e as Error).message || JOB_CUSTOMER_REQUIRED); return }
  const orgId = session.member?.orgId
  // Complete & invoice lands on invoiced. Kick delivery after the job uploads
  // so the finished email is not left as "No send recorded yet."
  void sync.run().finally(() => {
    if (orgId) void sendJobFinishedNotifications(useSupabaseClient(), orgId, true)
  })
  router.push(`/invoices/${inv.id}`)
  invoicing.value = false
}

/** The one big button: whatever comes next for this job. */
const isMoney = computed(() => job.value?.status === 'invoiced')
// Room under the content is reserved only while the money bar is on screen.
const hasBar = computed(() => isMoney.value && !!next.value)
const barPad = 'padding-bottom:calc(var(--tabbar-h, calc(var(--safe-bottom) + var(--tabbar))) + var(--actionbar-h, 96px) + 88px + var(--syncchip-h, 0px))'
const depNow = computed(() => invoice.value ? depositDue(invoice.value) : 0)
// While a deposit is outstanding the bar asks for the deposit, not the whole balance.
const dueNow = computed(() => money(depNow.value > 0 ? depNow.value : invoice.value ? balanceOf(invoice.value) : total.value))
const next = computed<{ label: string, icon: string, color: 'secondary' | 'success', run: () => void } | null>(() => {
  const j = job.value
  if (!j) return null
  switch (j.status) {
    case 'scheduled': return !j.scheduledDate
      ? maySchedule.value
        ? { label: 'Schedule job', icon: 'i-lucide-calendar-plus', color: 'secondary', run: openSchedule }
        : { label: 'Start job', icon: 'i-lucide-play', color: 'secondary', run: () => setStatus('in_progress') }
      : { label: 'Start job', icon: 'i-lucide-play', color: 'secondary', run: () => setStatus('in_progress') }
    case 'in_progress': return can.revenue
      ? { label: 'Complete & invoice', icon: 'i-lucide-check', color: 'success', run: completeAndInvoice }
      : { label: 'Mark completed', icon: 'i-lucide-check', color: 'success', run: () => setStatus('completed') }
    case 'completed': return can.revenue && !isImportedCompleted(j) ? { label: 'Create invoice', icon: 'i-lucide-receipt', color: 'success', run: completeAndInvoice } : null
    case 'invoiced': return (can.revenue || jobHasAssignee(j, session.member?.userId ?? '')) && j.invoiceId
      ? { label: 'Record payment', icon: 'i-lucide-banknote', color: 'success', run: () => router.push(`/invoices/${j.invoiceId}?pay=1`) }
      : null
    case 'cancelled': return { label: 'Reopen job', icon: 'i-lucide-rotate-ccw', color: 'secondary', run: () => setStatus('scheduled') }
    default: return null
  }
})
// Same rule as the banner: no line items means no invoice, so the button
// that would invoice shows as blocked instead of looking tappable.
const invoiceBlocked = computed(() => !!job.value && can.revenue && !job.value.invoiceId && !jobHasLineItems(job.value) &&
  (job.value.status === 'in_progress' || job.value.status === 'completed'))
const stepIndex = computed(() => {
  const j = job.value
  if (!j) return -1
  // An unscheduled job is still status "scheduled", but Scheduled is not done.
  if (j.status === 'scheduled' && !j.scheduledDate) return -1
  return JOB_FLOW.indexOf(j.status)
})

// ---- change status by hand (before there's an invoice)
const changing = ref(false)
const manual: JobStatus[] = ['scheduled', 'in_progress', 'completed', 'cancelled']
function statusChecked(s: JobStatus) {
  if (!job.value) return false
  if (s === 'scheduled' && !job.value.scheduledDate) return false
  return job.value.status === s
}
function pick(s: JobStatus) {
  changing.value = false
  setStatus(s)
}

interface FinishedMail {
  status: string
  outcome: string | null
  created_at: string
  claimed_at: string | null
  sent_at: string | null
}
const finishedJob = computed(() => can.revenue && !historical.value && job.value &&
  ['completed', 'invoiced', 'paid'].includes(job.value.status) ? job.value.id : undefined)
const history = ref<FinishedMail[]>([])
const mailError = ref('')
const mailLoaded = ref(false)
const resending = ref(false)
const latestStatus = computed(() => history.value[0]?.status)
const reasons: Record<string, string> = {
  'quiet-hours': 'Waiting for quiet hours to end',
  'type-off': 'Job finished emails are turned off',
  'no-email': 'Missing or invalid customer email',
  'qa-sandbox': 'QA Sandbox has no email redirect',
  'qa-redirected': 'Redirected to the QA inbox',
}
let requestId = 0
async function loadMail(resend = false) {
  const id = ++requestId
  const jobId = finishedJob.value
  const orgId = session.member?.orgId
  if (!jobId || !orgId) {
    if (id === requestId) mailLoaded.value = true
    return
  }
  if (resend) {
    more.value = false
    resending.value = true
  }
  try {
    const rows = await api<FinishedMail[]>('/api/jobs/finished-history', 'POST', {
      orgId, jobId, resendAfter: resend ? history.value[0]?.created_at ?? null : undefined,
    })
    if (id === requestId) {
      history.value = rows
      mailError.value = ''
      if (resend) toast.show('Job finished email · ' + (rows[0]?.outcome || rows[0]?.status || 'Check history'))
    }
  } catch (e) {
    if (id === requestId) mailError.value = (e as Error).message
  } finally {
    if (id === requestId) mailLoaded.value = true
    if (resend) resending.value = false
  }
}
// One watcher, one fetch per job load. Two watchers used to each call
// loadMail, so every job detail load POSTed finished-history twice.
watch([finishedJob, () => session.member?.orgId], async ([id, orgId], old) => {
  history.value = []
  mailError.value = ''
  mailLoaded.value = false
  await loadMail()
  if (!id || !orgId || !old || old[0] === id || history.value.length) return
  await sync.run().catch(() => {})
  await sendJobFinishedNotifications(useSupabaseClient(), orgId, true)
  await loadMail()
}, { immediate: true })
watch(finishedMailRevision, () => { if (!resending.value) void loadMail() })

// ---- more
const more = ref(false)
const sending = ref(false)
const canConfirm = computed(() => !!job.value?.scheduledDate && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(job.value.customer.email.trim()) && job.value.status !== 'cancelled')
// Paid: ask first, in the app (browser pop-ups can be blocked, and then the
// tap silently did nothing).
const confirmingDelete = ref(false)
const deleteTitle = computed(() => invoice.value?.status === 'paid' ? 'Delete a paid job?' : invoice.value ? 'Delete this job and invoice?' : 'Delete this job?')
function remove() {
  more.value = false
  confirmingDelete.value = true
}
function doRemove() {
  confirmingDelete.value = false
  const j = job.value!
  const undo = deleteJob(j.id)
  router.replace('/jobs')
  toast.show(`Job deleted${invoice.value ? ' with its invoice' : ''}`, { label: 'Undo', run: undo })
}
async function confirmAgain() {
  more.value = false
  sending.value = true
  try { toast.show(confirmationMessage(await sendConfirmation(job.value!.id))) } catch (e) { toast.show((e as Error).message) } finally { sending.value = false }
}
</script>

<template>
  <div v-if="job">
    <header class="topbar">
      <div class="side"><UButton to="/jobs" variant="ghost" size="lg" icon="i-lucide-chevron-left" class="back-btn">Jobs</UButton></div>
      <h1>{{ job.customer?.name || 'Job' }}</h1>
      <div class="side end">
        <UButton :to="`/jobs/${job.id}/edit`" variant="ghost" size="lg" icon="i-lucide-pencil" aria-label="Edit" class="min-h-[44px] min-w-[44px] justify-center" />
        <UButton variant="ghost" size="lg" icon="i-lucide-ellipsis" aria-label="More" class="min-h-[44px] min-w-[44px] justify-center" @click="more = true" />
      </div>
    </header>
    <div class="page" :style="hasBar ? barPad : undefined">
      <div class="job-summary" data-testid="job-summary">
        <div class="sum-top">
          <p class="sum-name">{{ job.customer?.name || 'Job' }}</p>
          <StatusBadge :status="jobStatus(job)" size="lg" />
        </div>
        <button v-if="maySchedule" type="button" class="sched-chip" data-testid="schedule-chip" @click="openSchedule">
          <UIcon name="i-lucide-calendar" class="size-5" />
          <span>{{ scheduleChipLabel }}</span>
        </button>
        <div v-else class="sched-chip static">
          <UIcon name="i-lucide-calendar" class="size-5" />
          <span>{{ scheduleChipLabel }}</span>
        </div>
      </div>

      <!-- Status: where the job is, and the next step -->
      <div class="card status-card">
        <div class="row status-head">
          <StatusBadge :status="jobStatus(job)" size="lg" data-testid="job-status" />
          <span class="spacer" />
          <UButton v-if="!job.invoiceId && job.status !== 'paid'" variant="ghost" size="lg" class="min-h-[44px] min-w-[44px]" @click="changing = true">Change status</UButton>
        </div>
        <ol class="steps" aria-label="Job progress">
          <li v-for="(s, i) in JOB_FLOW" :key="s" :class="{ done: stepIndex >= 0 && i < stepIndex, now: i === stepIndex, paid: s === 'paid' }">{{ JOB_STATUS[s].label }}</li>
        </ol>
        <p v-if="!jobHasCustomer(job) && job.status !== 'cancelled' && job.status !== 'paid'" class="warn-box" role="alert" data-testid="job-needs-customer" style="margin:10px 0 0">
          {{ JOB_CUSTOMER_REQUIRED }}
          <NuxtLink :to="`/jobs/${job.id}/edit`" class="btn" style="margin-top:8px;min-height:44px">Add customer</NuxtLink>
        </p>
        <p v-if="can.revenue && !job.invoiceId && !jobHasLineItems(job) && job.status !== 'cancelled' && job.status !== 'paid'" class="warn-box job-gate" role="alert" data-testid="job-needs-items" style="margin:10px 0 0">
          <span>{{ JOB_LINE_ITEMS_REQUIRED }}</span>
          <NuxtLink :to="`/jobs/${job.id}/edit`" class="btn" style="min-height:44px">Add line items</NuxtLink>
        </p>
        <UButton v-if="next && !isMoney" block size="xl" :color="next.color" :icon="next.icon" class="next" :disabled="invoiceBlocked" :aria-disabled="invoiceBlocked || undefined" @click="next.run">{{ next.label }}</UButton>
        <div v-else-if="job.status === 'paid'" class="paid-banner"><UIcon name="i-lucide-badge-check" class="size-6" /> Paid<template v-if="invoice?.payment"> · {{ money(invoice.payment.amount) }}</template></div>
        <UButton v-if="unscheduled && maySchedule" variant="soft" color="neutral" block size="lg" class="mt-1.5 min-h-[44px]" data-testid="start-job" @click="setStatus('in_progress')">Start job</UButton>
        <UButton v-if="can.revenue && job.status === 'scheduled'" variant="ghost" block size="lg" class="mt-1.5" :disabled="!jobHasLineItems(job)" :aria-disabled="!jobHasLineItems(job) || undefined" @click="completeAndInvoice">Complete & invoice now</UButton>
        <UButton v-if="can.revenue && job.status === 'in_progress'" variant="ghost" block size="lg" class="mt-1.5" @click="setStatus('completed')">Mark completed (invoice later)</UButton>
      </div>

      <!-- When and where -->
      <div class="card info">
        <button v-if="maySchedule" type="button" class="when when-tap" data-testid="when-card" :aria-label="job.scheduledDate ? 'Reschedule job' : 'Choose a date'" @click="openSchedule">
          <div v-if="job.scheduledDate" class="when-day">{{ dayLabel(job.scheduledDate) }}</div>
          <div v-else class="when-day none">Not scheduled</div>
          <div v-if="job.arrivalWindow" class="when-win tabular">{{ formatArrivalWindow(job.arrivalWindow) }}</div>
          <UIcon name="i-lucide-calendar-plus" class="size-5 when-ico" />
        </button>
        <div v-else class="when">
          <div v-if="job.scheduledDate" class="when-day">{{ dayLabel(job.scheduledDate) }}</div>
          <div v-if="job.arrivalWindow" class="when-win tabular">{{ formatArrivalWindow(job.arrivalWindow) }}</div>
        </div>
        <div v-if="depositFact" class="assignee" data-testid="job-deposit">Deposit <strong class="tabular">{{ money(depositFact.amount) }}</strong> · <strong :class="depositFact.due > 0 ? 'dep-unpaid' : 'dep-paid'">{{ depositFact.due > 0 ? 'Unpaid' : 'Paid' }}</strong></div>
        <p v-if="onClosedDay" class="warn-box" style="margin:10px 0 0"><UIcon name="i-lucide-triangle-alert" class="size-5 shrink-0" /><span>{{ closedNote }}</span></p>
        <div v-if="job.serviceAddress" class="addr">{{ job.serviceAddress }}</div>
        <NuxtLink v-if="equipment" :to="`/equipment/${equipment.id}`" class="assignee" style="display:block">
          Equipment: <strong>{{ equipment.kind === 'door' ? 'Door' : 'Opener' }} · {{ [equipment.brand, equipment.model].filter(Boolean).join(' ') || 'Unnamed' }}</strong>
        </NuxtLink>
        <div class="assignee">Assigned to <strong>{{ formatJobAssignees(job) }}</strong></div>
        <div class="actions field-acts" data-testid="job-field-actions">
          <a v-if="tel" :href="tel" class="act"><UIcon name="i-lucide-phone" class="size-5 shrink-0" />Call</a>
          <a v-if="tel" :href="textUrl(job.customer?.phone)" class="act"><UIcon name="i-lucide-message-square" class="size-5 shrink-0" />Text</a>
          <a v-if="mapUrl" :href="mapUrl" target="_blank" rel="noopener" class="act primary"><UIcon name="i-lucide-navigation" class="size-5 shrink-0" />Navigate</a>
          <NuxtLink v-if="quote" :to="`/q/${quote.id}/present`" class="act present" data-testid="job-present">Present</NuxtLink>
          <NuxtLink v-if="job.customerId" :to="`/customers/${job.customerId}`" class="act"><UIcon name="i-lucide-user" class="size-5 shrink-0" />Customer</NuxtLink>
        </div>
      </div>

      <UButton v-if="job.status === 'invoiced' && (can.revenue || jobHasAssignee(job, session.member?.userId ?? ''))" block size="lg" icon="i-lucide-credit-card"
        :to="job.invoiceId ? `/invoices/${job.invoiceId}` : { path: '/charge', query: { job: job.id } }">View invoice &amp; charge card</UButton>
      <InvoiceTimeline :quick-bill="job?.source === 'quick-bill'" v-if="invoice && (can.revenue || techLinkedInvoice)" :invoice="invoice" />

      <template v-if="warrantyRecord || existingCoverage.length">
        <div class="section-title">Warranty</div>
        <div class="list">
          <NuxtLink v-if="warrantyRecord" :to="`/warranties/${warrantyRecord.id}`" class="list-row">
            <span class="grow"><strong>Coverage from this job</strong><div style="margin-top:6px"><WarrantyChips :record="warrantyRecord" /></div></span>
            <span class="chev">›</span>
          </NuxtLink>
          <NuxtLink v-for="cov in existingCoverage" :key="cov.component.key + cov.record.id" :to="`/warranties/${cov.record.id}`" class="list-row">
            <span class="grow"><strong>Existing coverage on this door</strong><div class="sub">From an earlier job — don't charge for a covered part</div><div style="margin-top:6px"><WarrantyChips :record="cov.record" /></div></span>
            <span class="chev">›</span>
          </NuxtLink>
        </div>
      </template>

      <div class="section-title">Work</div>
      <div class="list">
        <div v-if="job.description" class="list-row" style="white-space:pre-line">{{ job.description }}</div>
        <div v-for="it in job.items" :key="it.id" class="list-row">
          <span class="grow">{{ it.name }}<span v-if="it.qty !== 1" class="muted"> × {{ it.qty }}</span></span>
          <span class="tabular">{{ money(it.price) }}</span>
        </div>
        <div v-if="!job.items.length" class="list-row muted">No line items yet</div>
        <div class="list-row total-row"><strong class="grow">Total</strong><strong class="tabular" data-testid="job-total">{{ money(total) }}</strong></div>
        <div v-if="can.revenue && historical?.invoiceNumber" class="list-row" data-testid="job-hist-invoice"><span class="grow muted">Imported invoice</span><strong class="tabular">#{{ historical.invoiceNumber }}</strong></div>
        <div v-if="can.revenue && historical" class="list-row muted" data-testid="job-imported">Imported from Housecall Pro history</div>
      </div>

      <div class="section-title">Job notes</div>
      <div class="card pad job-notes-card">
        <div class="note-head">
          <label for="job-notes">Only your team sees these</label>
          <DictateButton :model-value="job.notes ?? ''" @update:model-value="setJobNotes" />
        </div>
        <textarea id="job-notes" ref="notesField" class="input job-notes" rows="3" :value="job.notes ?? ''" placeholder="Gate code, parking, what the tech should know…" data-testid="job-notes" @input="setJobNotes(($event.target as HTMLTextAreaElement).value); growNotes($event.target)" />
        <UButton v-if="(job.notes ?? '').trim()" variant="ghost" size="lg" class="mt-1.5 min-h-[44px]" data-testid="job-notes-clear" @click="setJobNotes('')">Clear notes</UButton>
      </div>

      <div class="section-title">Photos</div>
      <PhotoGrid :job-id="job.id" :job="job" addable />

      <div class="section-title">Linked</div>
      <div class="list linked-list">
        <NuxtLink v-if="equipment && job.customerId" :to="`/equipment/${equipment.id}`" class="list-row"><span class="grow"><strong>{{ equipment.kind === 'door' ? 'Door' : 'Opener' }}</strong><div class="sub">{{ [equipment.brand, equipment.model, equipment.size].filter(Boolean).join(' · ') }}</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></NuxtLink>
        <NuxtLink v-if="quote" :to="`/q/${quote.id}`" class="list-row"><span class="grow"><strong>Quote #{{ quote.number }}</strong><div class="sub">{{ quote.title }}</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></NuxtLink>
        <NuxtLink v-if="invoice && (can.revenue || techLinkedInvoice)" :to="`/invoices/${invoice.id}`" class="list-row" data-testid="job-linked-invoice">
          <span class="grow"><strong>Invoice {{ invoiceLabel(invoice.number) }}</strong><div class="sub">{{ money(invoice.total) }}</div></span>
          <StatusBadge :status="INVOICE_STATUS[statusOf(invoice)]" />
        </NuxtLink>
        <NuxtLink v-else-if="techLinkedInvoice" :to="job.invoiceId ? `/invoices/${job.invoiceId}` : { path: '/charge', query: { job: job.id } }" class="list-row" data-testid="job-linked-invoice">
          <span class="grow"><strong>Invoice{{ techInvoice ? ` ${invoiceLabel(techInvoice.number)}` : '' }}</strong><div class="sub">{{ invoice ? money(invoice.total) : 'Balance due' }}</div></span>
          <StatusBadge v-if="techInvoice" :status="INVOICE_STATUS[techInvoice.status]" />
        </NuxtLink>
        <div v-if="job.confirmation && can.revenue" class="list-row"><span class="grow"><strong>{{ confirmationLabel(job.confirmation) }}</strong><div class="sub">{{ confirmationDetail(job.confirmation) }} · {{ formatCompanyMonthDayTime(job.confirmation.at, companyZone) }}</div></span></div>
        <template v-if="finishedJob">
          <div v-if="!mailLoaded" class="list-row muted" data-testid="finished-mail-loading">
            Job finished email · Checking send history…
          </div>
          <div v-else-if="mailError || !history.length" class="list-row muted">
            Job finished email · {{ mailError || 'No send recorded yet. Check sync.' }}
          </div>
          <div v-for="row in history" :key="row.created_at" class="list-row">
            <span class="grow"><strong>Job finished email · {{ row.status }}</strong>
              <div class="sub">{{ row.outcome ? (reasons[row.outcome] || row.outcome) + ' · ' : '' }}{{ formatCompanyDateTime(row.sent_at || row.claimed_at || row.created_at, companyZone) }}</div>
            </span>
          </div>
        </template>
        <div v-if="!finishedJob && !quote && !showLinkedInvoice && !job.confirmation" class="list-row muted">Nothing linked yet</div>
      </div>
    </div>

    <ScheduleSheet v-if="scheduling" :job="job" confirm-after-save @close="scheduling = false" @saved="onScheduled" />
    <div v-if="changing" class="sheet-backdrop" @click.self="changing = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Job status</h2><UButton variant="ghost" @click="changing = false">Done</UButton></div>
        <div class="list">
          <button v-for="s in manual" :key="s" class="list-row" @click="pick(s)">
            <span class="grow"><strong>{{ JOB_STATUS[s].label }}</strong></span><UIcon v-if="statusChecked(s)" name="i-lucide-check" class="size-5" />
          </button>
        </div>
        <p class="muted" style="margin:10px 4px 0;font-size:14px">Invoiced and Paid are set by the invoice.</p>
      </div>
    </div>
    <div v-if="confirmingDelete" class="sheet-backdrop" @click.self="confirmingDelete = false">
      <div class="sheet" role="alertdialog" aria-labelledby="del-h">
        <div class="grab" />
        <h2 id="del-h" style="font-size:21px;margin:4px 0 8px">{{ deleteTitle }}</h2>
        <p style="margin:0 0 16px;color:var(--ink-2)">
          <template v-if="invoice?.status === 'paid'">Its invoice {{ invoiceLabel(invoice.number) }} was paid {{ money(invoice.payment?.amount ?? invoice.total) }}{{ invoice.payment?.method === 'card' ? ' by card through Stripe' : '' }}. Deleting removes it from Paid this month.{{ invoice.payment?.method === 'card' ? ' It doesn’t refund the customer; do that in Stripe.' : '' }}</template>
          <template v-else-if="invoice">The job and invoice {{ invoiceLabel(invoice.number) }} will be removed from active records. You can undo immediately afterward, or restore the job from Recently deleted within 30 days.</template>
          <template v-else>This job will be removed from active records. You can undo immediately afterward, or restore it from Recently deleted within 30 days.</template>
        </p>
        <UButton color="error" block size="xl" class="sheet-cta" @click="doRemove">Delete job{{ invoice ? ' and invoice' : '' }}</UButton>
        <UButton variant="soft" color="neutral" block size="xl" class="sheet-cta" style="margin-top:8px" @click="confirmingDelete = false">Keep it</UButton>
      </div>
    </div>
    <div v-if="more" class="sheet-backdrop" @click.self="more = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Job</h2><UButton variant="ghost" @click="more = false">Done</UButton></div>
        <div class="list">
          <button v-if="finishedJob" class="list-row" :disabled="latestStatus === 'sending' || resending" @click="loadMail(true)">
            <span class="grow"><strong>Resend job finished email</strong><div class="sub">{{ latestStatus === 'pending' ? 'Retry queued email' : job.customer?.email }}</div></span>
          </button>
          <button class="list-row" :disabled="!canConfirm || sending" @click="confirmAgain">
            <span class="grow"><strong>{{ job.confirmation ? 'Send confirmation again' : 'Send confirmation email' }}</strong><div class="sub">{{ canConfirm ? job.customer?.email : 'Needs a date and the customer’s email' }}</div></span>
          </button>
          <button v-if="!job.invoiceId && job.status !== 'cancelled'" class="list-row" @click="more = false; setStatus('cancelled')"><span class="grow"><strong style="color:var(--red)">Cancel job</strong><div class="sub">Keeps it in the list as Cancelled</div></span></button>
          <button v-if="can.manage" class="list-row" @click="remove"><span class="grow"><strong style="color:var(--red)">Delete job</strong><div class="sub">For mistakes and test jobs{{ job.invoiceId ? '. Its invoice is deleted too' : '' }}. Owners and admins only.</div></span></button>
        </div>
      </div>
    </div>

    <MoneyBar v-if="hasBar && next" :label="next.label" :icon="next.icon" :caption="depNow > 0 ? 'Deposit due' : undefined" :amount="dueNow" @click="next.run" />
  </div>
  <div v-else class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <EmptyState icon="i-lucide-search-x" title="Job not found">
      It may have been deleted, or the link is wrong.
      <template #action><UButton to="/jobs" size="xl" icon="i-lucide-chevron-left">Back to jobs</UButton></template>
    </EmptyState>
  </div>
</template>

<style scoped>
.status-card { padding: 16px; margin-top: 4px; min-width: 0; }
.status-head { flex-wrap: wrap; min-width: 0; }
.back-btn { padding-left: 4px; }
.steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(5.5rem, 1fr)); gap: 8px 6px; list-style: none; padding: 0; margin: 14px 0; min-width: 0; }
/* Whole words only. Equal-width columns that fit the card at any width, so
   no label (Paid) is pushed past the right edge at 390px. */
.steps li { min-width: 0; overflow-wrap: normal; word-break: keep-all; text-align: center; font-size: var(--qm-text-xs); font-weight: 700; color: var(--ink-3); padding-top: 10px; border-top: 4px solid var(--line); }
.steps li.done { color: var(--green); border-color: var(--green); }
.steps li.now { color: var(--color-primary); border-color: var(--color-primary); }
.steps li.now.paid { color: var(--color-success); border-color: var(--color-success); }
.next { min-height: 68px; font-size: var(--qm-text-xl); font-weight: 800; border-radius: var(--qm-radius-lg); }
.sheet-cta { min-height: 54px; }
.paid-banner { min-height: 68px; display: flex; align-items: center; justify-content: center; gap: 8px; border-radius: var(--qm-radius-lg); background: var(--green-soft); color: var(--green); font-size: var(--qm-text-xl); font-weight: 800; }
.info { padding: 16px; margin-top: 12px; }
.when { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.when-day { font-size: var(--qm-text-2xl); font-weight: 800; color: var(--ink); }

.when-tap { width: 100%; min-height: 44px; text-align: left; background: none; border: 0; padding: 0; cursor: pointer; align-items: center; }
.job-summary {
  display: grid; gap: 10px; margin: 4px 0 12px; padding: 14px 16px;
  background: var(--sf-surface, var(--color-surface)); border-radius: 16px;
  box-shadow: var(--sf-panel-edge);
}
.sum-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; }
.sum-name {
  margin: 0; min-width: 0; font-size: 20px; font-weight: 700; line-height: 1.25;
  color: var(--sf-ink, var(--ink)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sched-chip {
  display: inline-flex; align-items: center; gap: 8px;
  min-height: 44px; padding: 0 12px; width: fit-content; max-width: 100%;
  border: 1px solid var(--sf-border, var(--line)); border-radius: 12px;
  background: var(--sf-surface-2, var(--bg)); color: var(--sf-ink, var(--ink));
  font: inherit; font-weight: 600; font-size: 14px; text-align: left;
}
.sched-chip.static { cursor: default; }
.sched-chip:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.when-ico { margin-left: auto; color: var(--blue); }
.dep-unpaid { color: var(--red); }
.dep-paid { color: var(--green); }
.when-day.none { color: var(--ink-2); font-size: var(--qm-text-lg); }
.when-win { font-size: var(--qm-text-xl); font-weight: 700; color: var(--ink); overflow-wrap: anywhere; min-width: 0; }
.addr { font-size: var(--qm-text-lg); margin-top: 8px; overflow-wrap: anywhere; min-width: 0; }
.assignee { margin-top: 6px; color: var(--ink-2); overflow-wrap: anywhere; }
.actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(72px, 100%), 1fr)); gap: 8px; margin-top: 14px; min-width: 0; }
.act {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 48px; height: 48px; padding: 0 8px; min-width: 0;
  background: var(--sf-surface-2, var(--bg)); border-radius: 12px;
  font-size: 14px; font-weight: 700; color: var(--sf-ink, var(--ink));
}
.act :deep(svg),
.act :deep(.iconify) { flex: 0 0 18px; flex-shrink: 0; width: 18px; height: 18px; }
@media (max-width: 480px) {
  .actions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.act.primary { background: var(--ui-primary); color: var(--color-on-primary); }
.act.present { background: var(--ui-primary); color: var(--color-on-primary); }
.chev { width: 20px; height: 20px; color: var(--ink-3); flex: 0 0 auto; }
.total-row { background: var(--bg); font-size: var(--qm-text-lg); }
.job-gate { flex-direction: column; align-items: stretch; }
.job-gate .btn { align-self: flex-start; }
.job-notes-card { padding: 16px; min-width: 0; }
.note-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 44px; }
.note-head label { font-weight: 600; font-size: var(--text-md); color: var(--ink-2); }
.job-notes { white-space: pre-wrap; overflow-wrap: anywhere; min-height: 88px; width: 100%; overflow: hidden; resize: none; }
.linked-list .sub { white-space: normal; overflow: visible; text-overflow: unset; }
.list-row:disabled { opacity: .45; }
</style>
