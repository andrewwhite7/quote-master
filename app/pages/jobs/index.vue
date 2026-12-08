<script setup lang="ts">
import { dayKey, groupJobs, jobTotal, showJobStatus, splitWindow } from '~/utils/jobs'
import { jobStatus } from '~/utils/status'
import { money } from '~/utils/helpers'

const { state } = useStore()
const { can } = useSession()
const show = ref<'open' | 'all'>('open')
const search = ref('')
const today = dayKey()
const unscheduledCount = computed(() => state.jobs.filter((j) => !j.scheduledDate && !['paid', 'cancelled'].includes(j.status)).length)

const groups = computed(() => {
  const s = search.value.trim().toLowerCase()
  const list = state.jobs.filter((j) =>
    (show.value === 'all' || (j.status !== 'paid' && j.status !== 'cancelled'))
    && (!s || [j.customer.name, j.serviceAddress, j.description, j.assigneeName].some((x) => (x ?? '').toLowerCase().includes(s))))
  return groupJobs(list, today)
})
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <div class="row">
      <h1 class="large-title" style="flex:1">Jobs</h1>
      <UButton to="/jobs/new" size="xl" icon="i-lucide-plus" class="new">New job</UButton>
    </div>
    <UInput v-model="search" type="search" size="xl" icon="i-lucide-search" placeholder="Search name, address, tech" class="w-full" />
    <div class="pills" style="margin:12px 0 4px" role="group" aria-label="Show">
      <button :class="{ on: show === 'open' }" :aria-pressed="show === 'open'" @click="show = 'open'">Open</button>
      <button :class="{ on: show === 'all' }" :aria-pressed="show === 'all'" @click="show = 'all'">All</button>
    </div>
    <div v-if="unscheduledCount" class="warn-box unscheduled-alert" role="status">
      <UIcon name="i-lucide-calendar-x" class="size-5 shrink-0" />
      <span><strong>{{ unscheduledCount }} job{{ unscheduledCount === 1 ? '' : 's' }} need{{ unscheduledCount === 1 ? 's' : '' }} scheduling</strong><br><span class="alert-sub">Add a date and assignee before dispatch.</span></span>
    </div>
    <EmptyState v-if="!state.jobs.length" icon="i-lucide-calendar" title="No jobs yet">
      Create one from an approved quote, or start a service call here.
      <template #action><UButton to="/jobs/new" size="xl" icon="i-lucide-plus">New job</UButton></template>
    </EmptyState>
    <p v-else-if="!groups.length" class="no-match"><UIcon name="i-lucide-search-x" class="size-6" />No jobs match.</p>
    <section v-for="g in groups" :id="g.key === 'none' ? 'unscheduled' : undefined" :key="g.key" class="day" :data-day="g.key">
      <div class="section-title" :class="{ today: g.key === today }"><span v-if="g.key === today" class="today-dot" aria-hidden="true" />{{ g.label }} <span class="count">{{ g.jobs.length }}</span></div>
      <div class="list">
        <NuxtLink v-for="j in g.jobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row jline">
          <span v-if="g.key !== 'none'" class="when tabular">
            <template v-if="j.arrivalWindow">
              <span class="t-start">{{ splitWindow(j.arrivalWindow).start }}</span>
              <span v-if="splitWindow(j.arrivalWindow).end" class="t-end">{{ splitWindow(j.arrivalWindow).end }}</span>
            </template>
            <span v-else class="t-any">Any time</span>
          </span>
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ j.customer.name || 'No name' }}</strong>
            <div class="sub">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</div>
          </span>
          <span style="text-align:right">
            <div v-if="can.revenue" class="tabular" style="font-weight:700;font-size:15px">{{ money(jobTotal(j)) }}</div>
            <StatusBadge v-if="showJobStatus(j)" :status="jobStatus(j)" class="mt-1" />
          </span>
        </NuxtLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.new { flex: 0 0 auto; }
.no-match { display: grid; justify-items: center; gap: 8px; color: var(--ink-3); padding: 30px; margin: 0; }
.count { color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 500; letter-spacing: 0; }
.today-dot { display: inline-block; width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--blue); }
.unscheduled-alert { margin: var(--space-3) 0; }
.alert-sub { font-size: var(--qm-text-sm); font-weight: 500; }
.when { flex: 0 0 52px; width: 52px; display: grid; gap: 2px; line-height: 1.15; font-size: var(--qm-text-sm); white-space: nowrap; }
.t-start { font-weight: 700; color: var(--ink); }
.t-end, .t-any { font-weight: 500; color: var(--ink-3); }
.t-any { font-size: var(--qm-text-xs); }
</style>
