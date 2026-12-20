<script setup lang="ts">
import { dayKey, groupJobs, jobDisplayTotal, jobHistorical, showJobStatus } from '~/utils/jobs'
import { jobStatus } from '~/utils/status'
import { money } from '~/utils/helpers'
import { unscheduledJobs, unscheduledNeedsLabel } from '~/utils/todayHome'
import { rowIsSelected, splitSelectedId } from '~/utils/splitView'
import { emptyListCopy, filteredEmptyCopy, listEmptyKind } from '~/utils/emptyState'

const { state } = useStore()
const { can } = useSession()
const route = useRoute()
const { show, search } = useJobsBoardState()
// ?filter=unscheduled is the Today alert's deep link; #unscheduled is the older form of it.
if (route.query.filter === 'unscheduled' || route.hash === '#unscheduled') show.value = 'unscheduled'
watch(() => route.query.filter, (f) => { if (f === 'unscheduled') show.value = 'unscheduled' })
const selectedId = computed(() => splitSelectedId(route.path))
const today = dayKey()
const unscheduledCount = computed(() => unscheduledJobs(state.jobs).length)

const groups = computed(() => {
  const s = search.value.trim().toLowerCase()
  const list = state.jobs.filter((j) =>
    (show.value === 'unscheduled' ? unscheduledJobs([j]).length > 0 : show.value === 'all' || (j.status !== 'paid' && j.status !== 'cancelled'))
    && (!s || [j.customer?.name, j.serviceAddress, j.description, j.assigneeName].some((x) => (x ?? '').toLowerCase().includes(s))))
  return groupJobs(list, today)
})
const visibleJobs = computed(() => groups.value.reduce((n, g) => n + g.jobs.length, 0))
const jobsKind = computed(() => listEmptyKind({
  total: state.jobs.length,
  visible: visibleJobs.value,
  query: search.value,
  filtered: show.value !== 'all',
}))
const jobsEmpty = computed(() => emptyListCopy('jobs', can))
const jobsFiltered = computed(() => filteredEmptyCopy({
  query: search.value,
  noun: 'jobs',
  hasFilters: show.value !== 'all',
}))
function resetJobFilters() {
  search.value = ''
  show.value = 'all'
}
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
      <button v-if="unscheduledCount || show === 'unscheduled'" :class="{ on: show === 'unscheduled' }" :aria-pressed="show === 'unscheduled'" data-testid="filter-unscheduled" @click="show = 'unscheduled'">Unscheduled ({{ unscheduledCount }})</button>
    </div>
    <button v-if="unscheduledCount && show !== 'unscheduled'" type="button" class="unsched-row" data-testid="unscheduled-banner" @click="show = 'unscheduled'">
      <UIcon name="i-lucide-calendar" class="size-5 unsched-ico" />
      <span class="unsched-label">{{ unscheduledNeedsLabel(unscheduledCount) }}</span>
      <span class="unsched-chev" aria-hidden="true">›</span>
    </button>
    <EmptyState v-if="jobsKind === 'empty'" :icon="jobsEmpty.icon" :title="jobsEmpty.title">
      {{ jobsEmpty.body }}
      <template v-if="jobsEmpty.action" #action>
        <UButton :to="jobsEmpty.action.to" size="xl" icon="i-lucide-plus">{{ jobsEmpty.action.label }}</UButton>
      </template>
    </EmptyState>
    <EmptyState v-else-if="jobsKind === 'filtered'" :icon="jobsFiltered.icon" :title="jobsFiltered.title">
      {{ jobsFiltered.body }}
      <template #action>
        <UButton size="xl" color="neutral" variant="outline" @click="resetJobFilters">{{ jobsFiltered.actionLabel }}</UButton>
      </template>
    </EmptyState>
    <section v-for="g in groups" :id="g.key === 'none' ? 'unscheduled' : undefined" :key="g.key" class="day" :data-day="g.key">
      <div class="section-title" :class="{ today: g.key === today }"><span v-if="g.key === today" class="today-dot" aria-hidden="true" />{{ g.label }} <span class="count">{{ g.jobs.length }}</span></div>
      <div class="list">
        <NuxtLink v-for="j in g.jobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row jline" :class="{ selected: rowIsSelected(j.id, selectedId) }" :aria-current="rowIsSelected(j.id, selectedId) ? 'page' : undefined">
          <JobTime v-if="g.key !== 'none'" :window="j.arrivalWindow" />
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ j.customer?.name || 'No name' }}</strong>
            <div class="sub">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</div>
          </span>
          <span style="text-align:right">
            <div v-if="can.revenue" class="tabular" style="font-weight:700;font-size:15px">{{ money(jobDisplayTotal(j)) }}</div>
            <div v-if="can.revenue && jobHistorical(j)" class="imported" data-testid="job-imported">Imported<template v-if="jobHistorical(j)?.invoiceNumber"> · #{{ jobHistorical(j)?.invoiceNumber }}</template></div>
            <StatusBadge v-if="showJobStatus(j)" :status="jobStatus(j)" class="mt-1" />
          </span>
        </NuxtLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.imported { font-size: 12px; color: var(--muted); max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.new { flex: 0 0 auto; }
.count { color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 500; letter-spacing: 0; }
.today-dot { display: inline-block; width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--blue); }
/* Card surface, not the filled warning block. Amber is only the bar and the icon. */
.unsched-row {
  display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; margin: var(--space-3) 0;
  padding: 10px 14px; text-align: left; cursor: pointer;
  background: var(--color-surface); color: var(--ink);
  border: 1px solid var(--line); border-left: 3px solid var(--color-warning);
  border-radius: var(--qm-radius-md); box-shadow: var(--qm-shadow-sm);
  font: inherit; font-weight: 600; font-size: var(--text-body);
}
.unsched-row:focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; }
.unsched-ico { color: var(--color-warning); flex: 0 0 auto; }
.unsched-label { flex: 1; min-width: 0; }
.unsched-chev { color: var(--ink-3); font-size: var(--qm-text-xl); line-height: 1; }
.jline.selected { background: color-mix(in srgb, var(--ui-primary) 12%, var(--color-surface)); }
</style>
