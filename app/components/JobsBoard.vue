<script setup lang="ts">
import { dayKey, groupJobs, jobDisplayTotal, isOpenJob, jobHistorical, showJobStatus } from '~/utils/jobs'
import { jobStatus } from '~/utils/status'
import { money } from '~/utils/helpers'
import { unscheduledJobs, unscheduledNeedsLabel } from '~/utils/todayHome'
import { rowIsSelected, splitSelectedId } from '~/utils/splitView'
import { emptyListCopy, filteredEmptyCopy, listEmptyKind } from '~/utils/emptyState'
import { presentPerson } from '~/utils/presentPerson'
import { formatJobAssignees, jobAssigneeNames } from '~/utils/jobAssignees'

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
    (show.value === 'unscheduled' ? unscheduledJobs([j]).length > 0 : show.value === 'all' || isOpenJob(j))
    && (!s || [j.customer?.name, j.serviceAddress, j.description, j.assigneeName, ...jobAssigneeNames(j)].some((x) => (x ?? '').toLowerCase().includes(s))))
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
const rowMeta = (j: { serviceAddress?: string, assigneeName?: string, assigneeNames?: string[], assigneeId?: string, assigneeIds?: string[] }) =>
  [j.serviceAddress, presentPerson(formatJobAssignees(j, ''))].filter(Boolean).join(' · ')
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <div class="row jobs-title">
      <h1 class="large-title" style="flex:1">Jobs</h1>
      <UButton to="/jobs/new" size="xl" icon="i-lucide-plus" class="new min-h-[44px]">New job</UButton>
    </div>
    <div class="jobs-toolbar">
      <UInput v-model="search" type="search" size="xl" icon="i-lucide-search" placeholder="Search name, address, tech" class="jobs-search w-full" />
      <div class="pills" role="group" aria-label="Show">
        <button type="button" :class="{ on: show === 'open' }" :aria-pressed="show === 'open'" @click="show = 'open'">Open</button>
        <button type="button" :class="{ on: show === 'all' }" :aria-pressed="show === 'all'" @click="show = 'all'">All</button>
        <button v-if="unscheduledCount || show === 'unscheduled'" type="button" :class="{ on: show === 'unscheduled' }" :aria-pressed="show === 'unscheduled'" data-testid="filter-unscheduled" @click="show = 'unscheduled'">Unscheduled ({{ unscheduledCount }})</button>
      </div>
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
      <div class="day-head" :class="{ today: g.key === today }">
        <span v-if="g.key === today" class="today-dot" aria-hidden="true" />
        <span class="day-label">{{ g.label }}</span>
        <span class="count tabular">{{ g.jobs.length }}</span>
      </div>
      <div class="job-list">
        <JobRow
          v-for="j in g.jobs"
          :key="j.id"
          :to="`/jobs/${j.id}`"
          :name="j.customer?.name || 'No name'"
          :meta="rowMeta(j)"
          :window="j.arrivalWindow"
          :show-time="g.key !== 'none'"
          :total="can.revenue ? money(jobDisplayTotal(j)) : null"
          :status="showJobStatus(j) ? jobStatus(j) : undefined"
          :selected="rowIsSelected(j.id, selectedId)"
        >
          <template v-if="can.revenue && jobHistorical(j)" #trail>
            <div class="imported" data-testid="job-imported">Imported<template v-if="jobHistorical(j)?.invoiceNumber"> · #{{ jobHistorical(j)?.invoiceNumber }}</template></div>
          </template>
        </JobRow>
      </div>
    </section>
  </div>
</template>

<style scoped>
.page { min-width: 0; }
.jobs-title { margin-bottom: 8px; }
.jobs-toolbar {
  position: sticky; top: 0; z-index: 6;
  padding: 4px 0 8px;
  background: var(--sf-canvas, var(--bg));
}
.jobs-search :deep(input) { min-height: 44px; }
.pills { margin: 10px 0 0; }
.pills button { min-height: 44px; }
.imported { font-size: 12px; color: var(--sf-ink-3, var(--muted)); max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.new { flex: 0 0 auto; }
.day { margin-top: 8px; }
.day-head {
  display: flex; align-items: center; gap: 8px;
  margin: 14px 4px 8px; min-height: 24px;
  font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--sf-ink-3, var(--ink-3));
}
.day-head.today { color: var(--sf-ink, var(--ink)); }
.day-label { min-width: 0; }
.count { color: var(--sf-ink-3, var(--ink-3)); font-size: 13px; font-weight: 700; letter-spacing: 0; font-variant-numeric: tabular-nums; }
.today-dot { display: inline-block; width: 8px; height: 8px; border-radius: var(--radius-full); background: var(--ui-primary); flex: 0 0 auto; }
.job-list {
  min-width: 0; max-width: 100%;
  background: var(--sf-surface, var(--color-surface));
  border-radius: 12px; box-shadow: var(--sf-panel-edge); overflow: hidden;
}
.unsched-row {
  display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; margin: var(--space-3) 0;
  padding: 10px 14px; text-align: left; cursor: pointer;
  background: var(--sf-surface, var(--color-surface)); color: var(--sf-ink, var(--ink));
  border: 0; border-left: 3px solid var(--ui-warning, var(--color-warning));
  border-radius: 12px; box-shadow: var(--sf-panel-edge);
  font: inherit; font-weight: 600; font-size: 15px;
}
.unsched-row:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.unsched-ico { color: var(--ui-warning, var(--color-warning)); flex: 0 0 auto; }
.unsched-label { flex: 1; min-width: 0; }
.unsched-chev { color: var(--sf-ink-3, var(--ink-3)); font-size: 20px; line-height: 1; }
</style>
