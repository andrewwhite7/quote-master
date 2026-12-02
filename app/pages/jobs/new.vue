<script setup lang="ts">
// New job: from an approved quote (?quote=<id>), for a saved customer
// (?customer=<id>), or blank (service calls and diagnostics).
import type { Job } from '~/utils/types'
import { pickDetails } from '~/utils/customers'

definePageMeta({ layout: false })
const route = useRoute()
const router = useRouter()
const { state, blankJob, jobFromQuote, jobForQuote, addJob } = useStore()
const { sendConfirmation } = useJobs()
const toast = useToast()

const quote = computed(() => state.quotes.find((q) => q.id === route.query.quote))
// A quote that already has a job opens that job instead of making a second one.
const existing = computed(() => quote.value ? jobForQuote(quote.value.id) : undefined)
if (existing.value) await navigateTo(`/jobs/${existing.value.id}`, { replace: true })

function start(): Job {
  if (quote.value?.approval) return jobFromQuote(quote.value)
  const j = blankJob()
  const c = state.customers.find((x) => x.id === route.query.customer)
  if (c) { j.customerId = c.id; j.customer = pickDetails(c); j.serviceAddress = c.address }
  return j
}
const draft = start()

async function save(j: Job, opts: { sendConfirmation: boolean }) {
  const added = addJob(j)
  await router.replace(`/jobs/${added.id}`)
  if (!opts.sendConfirmation) { toast.show('Job created'); return }
  try {
    const to = await sendConfirmation(added.id)
    toast.show(`Job created · confirmation emailed to ${to}`)
  } catch (e) {
    toast.show(`Job created. Confirmation not sent: ${(e as Error).message}`)
  }
}
</script>

<template>
  <div>
    <header class="topbar">
      <div class="side"><button class="btn ghost sm" style="padding-left:4px" @click="router.back()">‹ Back</button></div>
      <h1>{{ quote ? `Job from quote #${quote.number}` : 'New job' }}</h1>
      <div class="side end" />
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px)">
      <JobForm :job="draft" mode="create" @save="save" @cancel="router.back()" />
    </div>
  </div>
</template>
