<script setup lang="ts">
import { confirmationMessage } from '~/composables/useJobs'
// Hand-the-iPad-over view. Approval and signature save straight onto the quote.
import { previewMonths } from '~/utils/financing'
import { toShared } from '~/utils/share'
import { hashOf } from '~/utils/esign'
import { isExpired } from '~/utils/expiry'
import { quoteContentProblem } from '~/utils/quoteValidation'
import { depositFactFromInvoice } from '~/utils/estimatePresent'
import { scheduledLabel } from '~/utils/jobs'
import { reconcile } from '~/utils/sync'
import type { Job } from '~/utils/types'
import type { ApprovePayload } from '~/components/QuoteDocument.vue'

definePageMeta({ layout: false })

const route = useRoute()
const { state, ensureJobForApproval, jobForQuote } = useStore()
const toast = useAppToast()
const { requestConfirmation, deliverRequested } = useJobs()
const agreement = useAgreement()
const expired = computed(() => !!q.value && isExpired(q.value.createdAt, state.settings.validDays))
const q = computed(() => state.quotes.find((x) => x.id === route.params.id))
const problem = computed(() => q.value ? quoteContentProblem(q.value) : null)
const shared = computed(() => q.value && { ...toShared(q.value, state.settings), previewMonths: previewMonths(state.settings) })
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
const scheduling = ref(false)
async function onScheduled(next: Job, opts: { sendConfirmation: boolean }) {
  scheduling.value = false
  const j = job.value
  if (!j) return
  reconcile(j as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>)
  toast.show(`Scheduled · ${scheduledLabel(j)}`)
  // Same as the job page: the sheet promised an email, so send it.
  if (opts.sendConfirmation) {
    requestConfirmation(j.id)
    const r = await deliverRequested(j.id)
    if (r.status === 'sent' || r.status === 'redirected' || r.status === 'skipped') toast.show(`Scheduled · ${confirmationMessage(r)}`)
    else if (r.status === 'queued') toast.show('Scheduled · confirmation will send when the job has synced')
    else if (r.status === 'failed') toast.show(`Scheduled · ${r.message}`)
  }
}

// Works offline: the signed record is kept on the quote and uploads with it.
async function approve(p: ApprovePayload) {
  const quote = q.value!
  const hash = await hashOf(shared.value)
  quote.addOns.forEach((a) => (a.selected = p.addOnIds.includes(a.id)))
  quote.approval = { ...p, showItems: quote.showItems === true, at: new Date().toISOString(), via: 'device', hash, userAgent: navigator.userAgent.slice(0, 400) }
  quote.status = 'approved'
  ensureJobForApproval(quote)
  // Background: upload, then email the signed copy. Offline is fine; the editor retries.
  void agreement.deliver(quote.id)
}
</script>

<template>
  <div v-if="q && shared && !problem">
    <QuoteDocument :quote="shared" mode="device" :approved="q.approval" :expired="expired" :deposit="deposit" @approve="approve">
      <template #corner>
        <NuxtLink v-if="q.approval && job" :to="`/jobs/${job.id}`" class="exit no-print" aria-label="Done, go to the job" data-testid="present-done"><UIcon name="i-lucide-x" class="size-5" /></NuxtLink>
        <NuxtLink v-else :to="`/q/${q.id}`" class="exit no-print" aria-label="Back to editor"><UIcon name="i-lucide-x" class="size-5" /></NuxtLink>
      </template>
      <template v-if="job" #approved-actions>
        <div class="sched-actions no-print">
          <button type="button" class="btn primary" style="min-height:48px" data-testid="present-schedule" @click="scheduling = true">{{ job.scheduledDate ? 'Reschedule job' : 'Schedule job' }}</button>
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
.exit {
  width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; flex: 0 0 48px;
  background: rgba(255, 255, 255, .12); color: rgba(255, 255, 255, .85);
}
</style>
