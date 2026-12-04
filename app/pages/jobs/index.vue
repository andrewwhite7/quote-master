<script setup lang="ts">
import { dayKey, groupJobs, JOB_STATUS_LABEL, jobTotal } from '~/utils/jobs'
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
      <NuxtLink to="/jobs/new" class="btn primary new">+ New job</NuxtLink>
    </div>
    <input v-model="search" class="input" type="search" placeholder="Search name, address, tech">
    <div class="pills" style="margin:12px 0 4px">
      <button :class="{ on: show === 'open' }" @click="show = 'open'">Open</button>
      <button :class="{ on: show === 'all' }" @click="show = 'all'">All</button>
    </div>
    <div v-if="unscheduledCount" class="warn-box unscheduled-alert" role="status">
      <span aria-hidden="true">⚠️</span>
      <span><strong>{{ unscheduledCount }} job{{ unscheduledCount === 1 ? '' : 's' }} need{{ unscheduledCount === 1 ? 's' : '' }} scheduling</strong><br><span class="alert-sub">Add a date and assignee before dispatch.</span></span>
    </div>
    <div v-if="!state.jobs.length" class="card empty" style="margin-top:12px">
      <h2>No jobs yet</h2>
      <p class="muted" style="margin:0 0 18px">Create one from an approved quote, or start a service call here.</p>
      <NuxtLink to="/jobs/new" class="btn primary">New job</NuxtLink>
    </div>
    <p v-else-if="!groups.length" class="muted" style="text-align:center;padding:30px">No jobs match.</p>
    <section v-for="g in groups" :id="g.key === 'none' ? 'unscheduled' : undefined" :key="g.key" class="day" :data-day="g.key">
      <div class="section-title" :class="{ today: g.key === today }">{{ g.label }} <span class="count">{{ g.jobs.length }}</span></div>
      <div class="list">
        <NuxtLink v-for="j in g.jobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row jline">
          <span class="when tabular">{{ j.arrivalWindow || '—' }}</span>
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ j.customer.name || 'No name' }}</strong>
            <div class="sub">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</div>
          </span>
          <span style="text-align:right">
            <div v-if="can.revenue" class="tabular" style="font-weight:700;font-size:15px">{{ money(jobTotal(j)) }}</div>
            <span class="chip" :class="j.status" style="margin-top:4px">{{ JOB_STATUS_LABEL[j.status] }}</span>
          </span>
        </NuxtLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.new { border-radius: var(--qm-radius-xl); }
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.section-title.today { color: var(--blue); }
.unscheduled-alert { margin: var(--space-3) 0; }
.alert-sub { font-size: var(--qm-text-sm); font-weight: 500; }
.when { flex: 0 0 auto; min-width: 84px; white-space: nowrap; font-weight: 700; font-size: var(--qm-text-sm); color: var(--color-primary); }
.chip { text-transform: none; }
</style>
