<script setup lang="ts">
import type { Job } from '~/utils/types'
import { uid } from '~/utils/helpers'

const { can } = useSession()
const { blankJob, addJob, invoiceJob, state } = useStore()
const toast = useAppToast()
const router = useRouter()
const draft = blankJob()
draft.items.push({ id: uid(), name: '', qty: 1, price: 0 })

function save(job: Job) {
  if (!can.revenue) return
  // Repeated taps before navigation reuse the same draft and invoice.
  const saved = state.jobs.find(j => j.id === job.id)
  job.source = 'quick-bill'
  job.status = 'completed'
  try {
    const invoice = invoiceJob(saved ?? addJob(job))
    router.replace(`/invoices/${invoice.id}`)
  } catch (e) {
    toast.show((e as Error).message || 'Could not create this invoice.')
  }
}
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">Quick bill</h1>
    <template v-if="can.revenue">
      <p class="muted">Bill for work you’ve already done. You’ll review the invoice before it’s sent.</p>
      <JobForm :job="draft" mode="quick-bill" @save="save" @cancel="router.replace('/invoices')" />
    </template>
    <p v-else class="muted">Invoices are available to owners and admins.</p>
  </div>
</template>
