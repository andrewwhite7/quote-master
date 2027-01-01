<script setup lang="ts">
import { confirmationMessage } from '~/composables/useJobs'
// Hand-the-iPad-over view. Approval and signature save straight onto the quote.
// Scheduling is a later, optional step on the job the approval already made.
// A failed or skipped schedule never changes the approval.
import { applyOptionalSchedule, refusalToSchedule } from '~/utils/approvalSchedule'
import { financingPreviewFields } from '~/utils/financing'
import { toShared } from '~/utils/share'
import { hashOf } from '~/utils/esign'
import { isExpired } from '~/utils/expiry'
import { quoteContentProblem } from '~/utils/quoteValidation'
import { readNotificationSettings } from '../../../../shared/utils/customerNotifications'
import { canSendScheduleConfirmation } from '~/utils/scheduleSheet'
import { depositFactFromInvoice } from '~/utils/estimatePresent'
import { publicHandoffFromRecords } from '~/utils/customerHandoff'
import { scheduledLabel } from '~/utils/jobs'
import { SCHEDULE_TECH_ASSIGNEE, SCHEDULE_TECH_JOB } from '~/utils/scheduleSheet'
import { reconcile } from '~/utils/sync'
import type { Job } from '~/utils/types'
import type { ApprovePayload } from '~/components/QuoteDocument.vue'

definePageMeta({ layout: false })

const route = useRoute()
const { state, ensureJobForApproval, jobForQuote } = useStore()
const { session } = useSession()
const toast = useAppToast()
const { requestConfirmation, deliverRequested } = useJobs()
const agreement = useAgreement()
const doc = ref<{ closeMoment: () => void } | null>(null)
const SCHEDULE_KEPT = 'Couldn’t save the schedule. The approval still stands.'
const expired = computed(() => !!q.value && isExpired(q.value.createdAt, state.settings.validDays))
const q = computed(() => state.quotes.find((x) => x.id === route.params.id))
const problem = computed(() => q.value ? quoteContentProblem(q.value) : null)
const shared = computed(() => q.value && { ...toShared(q.value, state.settings), ...financingPreviewFields(state.settings) })
const deposit = computed(() => {
  const id = q.value?.id
  const invoices = state.invoices
  if (!id || !Array.isArray(invoices)) return null
  for (const inv of invoices) {
    if (inv?.quoteId !== id) continue
    const fact = depositFactFromInvoice(inv)
    if (fact) return fact
  }
  return null
})

// The job this approval made. Schedule job opens the same sheet as the job page.
const job = computed(() => q.value ? jobForQuote(q.value.id) : undefined)
const handoff = computed(() => publicHandoffFromRecords({
  job: job.value,
  fallbackAddress: q.value?.customer.address,
}))
const scheduling = ref(false)
function openSchedule() {
  doc.value?.closeMoment()
  scheduling.value = true
}
async function onScheduled(next: Job, opts: { sendConfirmation: boolean }) {
  scheduling.value = false
  const j = job.value
  const quote = q.value
  // No job yet, or the quote is not approved: do not invent one here.
  if (!j || !quote?.approval) {
    toast.show(SCHEDULE_KEPT)
    return
  }
  const problem = refusalToSchedule({
    date: next.scheduledDate,
    role: session.member?.role,
    userId: session.member?.userId ?? '',
    jobAssigneeId: j,
    nextAssigneeId: next,
  })
  if (problem) {
    toast.show(problem === SCHEDULE_TECH_JOB || problem === SCHEDULE_TECH_ASSIGNEE ? problem : SCHEDULE_KEPT)
    return
  }
  const scheduled = applyOptionalSchedule(j, {
    scheduledDate: next.scheduledDate,
    arrivalWindow: next.arrivalWindow,
    assigneeId: next.assigneeId ?? '',
    assigneeName: next.assigneeName ?? '',
    assigneeIds: next.assigneeIds,
    assigneeNames: next.assigneeNames,
  }, new Date().toISOString())
  if (!scheduled) {
    toast.show(SCHEDULE_KEPT)
    return
  }
  try {
    reconcile(j as unknown as Record<string, unknown>, scheduled as unknown as Record<string, unknown>)
  } catch {
    toast.show(SCHEDULE_KEPT)
    return
  }
  toast.show(`Scheduled · ${scheduledLabel(j)}`)
  // The in-sheet checkbox is an explicit opt-in. When Job booked confirmation
  // is on, the first schedule sends automatically.
  const auto = !j.confirmation && readNotificationSettings(state.settings).notifyJobBooked && canSendScheduleConfirmation(j.customer.email)
  if (!opts.sendConfirmation && !auto) return
  try {
    requestConfirmation(j.id)
    const r = await deliverRequested(j.id)
    if (r.status === 'sent' || r.status === 'redirected' || r.status === 'skipped') toast.show(`Scheduled · ${confirmationMessage(r)}`)
    else if (r.status === 'queued') toast.show('Scheduled · confirmation will send when the job has synced')
    else if (r.status === 'failed') toast.show(`Scheduled · ${r.message}`)
  } catch (e) {
    toast.show(`Scheduled · ${(e as Error).message || 'the confirmation email did not send'}`)
  }
}

// Works offline: the signed record is kept on the quote and uploads with it.
async function approve(p: ApprovePayload) {
  const quote = q.value!
  const hash = await hashOf(shared.value)
  quote.addOns.forEach((a) => (a.selected = p.addOnIds.includes(a.id)))
  quote.approval = { ...p, showItems: shared.value?.si === true, at: new Date().toISOString(), via: 'device', hash, userAgent: navigator.userAgent.slice(0, 400) }
  quote.status = 'approved'
  ensureJobForApproval(quote)
  // Background: upload, then email the signed copy. Offline is fine; the editor retries.
  void agreement.deliver(quote.id)
}
</script>

<template>
  <div v-if="q && shared && !problem">
    <QuoteDocument ref="doc" :quote="shared" mode="device" :approved="q.approval" :expired="expired" :deposit="deposit" :handoff="handoff" :time-zone="state.settings.timeZone" @approve="approve">
      <template #corner>
        <NuxtLink v-if="q.approval && job" :to="`/jobs/${job.id}`" class="exit no-print" aria-label="Done, go to the job" data-testid="present-done"><UIcon name="i-lucide-x" class="size-5" /></NuxtLink>
        <NuxtLink v-else :to="`/q/${q.id}`" class="exit no-print" aria-label="Back to editor"><UIcon name="i-lucide-x" class="size-5" /></NuxtLink>
      </template>
      <template v-if="job" #moment-actions>
        <div class="moment-sched no-print">
          <button type="button" class="btn primary" data-testid="present-schedule" @click="openSchedule">{{ job.scheduledDate ? 'Reschedule job' : 'Schedule job' }}</button>
          <NuxtLink :to="`/jobs/${job.id}`" class="btn" data-testid="present-done-btn">Done</NuxtLink>
        </div>
      </template>
      <template v-if="job" #approved-actions>
        <div class="sched-actions no-print">
          <button type="button" class="btn primary" style="min-height:48px" data-testid="present-schedule" @click="openSchedule">{{ job.scheduledDate ? 'Reschedule job' : 'Schedule job' }}</button>
          <NuxtLink :to="`/jobs/${job.id}`" class="btn" style="min-height:48px" data-testid="present-done-btn">Done</NuxtLink>
        </div>
      </template>
    </QuoteDocument>
    <ScheduleSheet v-if="scheduling && job" :job="job" @close="scheduling = false" @saved="onScheduled" />
  </div>
  <div v-else-if="q && problem" class="page empty" style="padding-top:80px">
    <h2>Quote needs attention</h2>
    <p class="warn-box" style="margin:16px auto;max-width:520px">{{ problem }}</p>
    <NuxtLink :to="`/q/${q.id}`" class="btn primary">Back to quote</NuxtLink>
  </div>
</template>

<style scoped>
.sched-actions { display: flex; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
.moment-sched { display: flex; flex-direction: column; gap: 10px; width: 100%; }
.moment-sched .btn { width: 100%; min-height: 48px; justify-content: center; }
.exit {
  width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; flex: 0 0 48px;
  margin-left: 4px;
  background: var(--sf-surface-2, var(--bg)); color: var(--sf-ink, var(--ink));
  box-shadow: 0 0 0 1px var(--sf-border, var(--line));
}
</style>
