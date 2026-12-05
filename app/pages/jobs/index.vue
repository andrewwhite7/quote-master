<script setup lang="ts">
import { dayKey, groupJobs, JOB_STATUS_LABEL, jobTotal } from '~/utils/jobs'
import { money } from '~/utils/helpers'

const { state } = useStore()
const show = ref<'open' | 'all'>('open')
const search = ref('')
const today = dayKey()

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
      <NuxtLink to="/jobs/new" class="btn primary new"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/></svg> New job</NuxtLink>
    </div>
    <input v-model="search" class="input" type="search" placeholder="Search name, address, tech">
    <div class="pills" style="margin:12px 0 4px">
      <button :class="{ on: show === 'open' }" @click="show = 'open'">Open</button>
      <button :class="{ on: show === 'all' }" @click="show = 'all'">All</button>
    </div>
    <div v-if="!state.jobs.length" class="card empty" style="margin-top:12px">
      <h2>No jobs yet</h2>
      <p class="muted" style="margin:0 0 18px">Create one from an approved quote, or start a service call here.</p>
      <NuxtLink to="/jobs/new" class="btn primary">New job</NuxtLink>
    </div>
    <p v-else-if="!groups.length" class="muted" style="text-align:center;padding:30px">No jobs match.</p>
    <section v-for="g in groups" :key="g.key" class="day" :data-day="g.key">
      <div class="section-title" :class="{ today: g.key === today }">{{ g.label }} <span class="count">{{ g.jobs.length }}</span></div>
      <div class="list">
        <NuxtLink v-for="j in g.jobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row jline">
          <span class="when tabular">{{ j.arrivalWindow || '—' }}</span>
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ j.customer.name || 'No name' }}</strong>
            <div class="sub">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</div>
          </span>
          <span style="text-align:right">
            <div class="tabular" style="font-weight:700;font-size:15px">{{ money(jobTotal(j)) }}</div>
            <span class="chip" :class="j.status" style="margin-top:4px">{{ JOB_STATUS_LABEL[j.status] }}</span>
          </span>
        </NuxtLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.new { border-radius: 22px; }
.count { background: var(--navy-soft); color: var(--navy); border-radius: 999px; padding: 1px 8px; font-size: 12px; letter-spacing: 0; }
.section-title.today { color: var(--blue); }
.when { flex: 0 0 auto; min-width: 84px; white-space: nowrap; font-weight: 700; font-size: 13px; color: var(--navy); }
.chip { text-transform: none; }
</style>
