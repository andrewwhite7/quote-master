<script setup lang="ts">
import type { Job } from '~/utils/types'
import { reconcile } from '~/utils/sync'

definePageMeta({ layout: false })
const route = useRoute()
const router = useRouter()
const { state } = useStore()
const toast = useAppToast()
const job = computed(() => state.jobs.find((j) => j.id === route.params.id))

function save(j: Job) {
  // Update in place: the job screen holds a reference to this object.
  if (job.value) reconcile(job.value as unknown as Record<string, unknown>, j as unknown as Record<string, unknown>)
  toast.show('Saved')
  router.back()
}
</script>

<template>
  <div v-if="job">
    <header class="topbar">
      <div class="side"><button class="btn ghost sm" style="padding-left:4px" @click="router.back()">‹ Back</button></div>
      <h1>Edit job</h1>
      <div class="side end" />
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px + var(--syncchip-h, 0px))">
      <p v-if="job.invoiceId" class="warn-box" style="margin:6px 0 0">This job is invoiced. Changes here don’t change its invoice.</p>
      <JobForm :job="job" mode="edit" @save="save" @cancel="router.back()" />
    </div>
  </div>
  <div v-else class="page empty"><h2>Job not found</h2><NuxtLink to="/jobs" class="btn" style="margin-top:12px">Back to jobs</NuxtLink></div>
</template>
