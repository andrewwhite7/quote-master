<script setup lang="ts">
import type { Job } from '~/utils/types'
import { uid } from '~/utils/helpers'

const { can } = useSession()
const { blankJob, addJob, invoiceJob, state } = useStore()
const router = useRouter()
const draft = blankJob()
draft.items.push({ id: uid(), name: '', qty: 1, price: 0 })

function save(job: Job) {
  if (!can.revenue) return
  // Repeated taps before navigation reuse the same draft and invoice.
  const saved = state.jobs.find(j => j.id === job.id)
  job.source = 'quick-bill'
  job.status = 'completed'
  job.description = job.items[0]!.name.trim()
  const invoice = invoiceJob(saved ?? addJob(job))
  router.replace(`/invoices/${invoice.id}`)
}
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">Quick bill</h1>
    <template v-if="can.revenue">
      <p class="muted">Create a completed job and review its invoice before sending.</p>
      <JobForm :job="draft" mode="quick-bill" @save="save" @cancel="router.replace('/invoices')" />
    </template>
    <p v-else class="muted">Invoices are available to owners and admins.</p>
  </div>
</template>
