<script setup lang="ts">
import { money } from '~/utils/helpers'
import { byWindow, dayKey, dayLabel, JOB_STATUS_LABEL, jobTotal } from '~/utils/jobs'
import { paidInMonth, unpaidTotals } from '~/utils/payments'

const { state } = useStore()
const { can } = useSession()

// Money comes from paid invoices only (not approved quotes): every payment
// recorded this month (local time), summed. Recomputed from the data each
// time, so a second payment always moves it.
const stats = computed(() => ({
  openCount: state.quotes.filter((q) => q.status === 'sent').length,
  paid: paidInMonth(state.invoices),
  unpaid: unpaidTotals(state.invoices),
}))
// Today's work, at the top of the app.
const today = dayKey()
const todaysJobs = computed(() => state.jobs.filter((j) => j.scheduledDate === today && j.status !== 'cancelled').sort(byWindow))
const unscheduledJobs = computed(() => state.jobs.filter((j) => !j.scheduledDate && !['paid', 'cancelled'].includes(j.status)))
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <section class="today" aria-labelledby="today-h">
        <div class="row">
          <h1 id="today-h" class="large-title" style="flex:1;margin-bottom:2px">Today</h1>
          <NuxtLink to="/jobs/new" class="btn new-job">+ New job</NuxtLink>
          <NuxtLink to="/quotes?new=1" class="btn primary new-job">+ New quote</NuxtLink>
        </div>
        <p class="muted today-date">{{ new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) }}</p>
        <div class="list" data-testid="todays-jobs">
          <NuxtLink v-for="j in todaysJobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row tjob">
            <span class="when tabular">{{ j.arrivalWindow || 'Any time' }}</span>
            <span class="grow">
              <strong class="ellipsis" style="display:block">{{ j.customer.name || 'No name' }}</strong>
              <div class="sub">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</div>
            </span>
            <span style="text-align:right">
              <div v-if="can.revenue" class="tabular" style="font-weight:700;font-size:15px">{{ money(jobTotal(j)) }}</div>
              <span class="chip" :class="j.status" style="margin-top:4px;text-transform:none">{{ JOB_STATUS_LABEL[j.status] }}</span>
            </span>
          </NuxtLink>
          <div v-if="!todaysJobs.length" class="list-row muted">No jobs scheduled {{ dayLabel(today).toLowerCase() }}.</div>
        </div>
        <NuxtLink to="/jobs" class="btn ghost block" style="margin-top:6px">All jobs ›</NuxtLink>
      </section>

      <NuxtLink v-if="unscheduledJobs.length" to="/jobs#unscheduled" class="warn-box unscheduled-alert" role="status">
        <span aria-hidden="true">⚠️</span>
        <span><strong>{{ unscheduledJobs.length }} job{{ unscheduledJobs.length === 1 ? '' : 's' }} need{{ unscheduledJobs.length === 1 ? 's' : '' }} scheduling</strong><br><span class="alert-sub">Add a date and assignee so the work doesn’t fall through the cracks.</span></span>
      </NuxtLink>

      <div v-if="can.revenue" class="stats">
        <NuxtLink to="/quotes?status=sent" class="stat">
          <span class="stat-n">{{ stats.openCount }}</span>
          <span class="stat-l">Waiting on customer</span>
        </NuxtLink>
        <NuxtLink to="/jobs" class="stat">
          <span class="stat-n green tabular" data-testid="paid-this-month">{{ money(stats.paid.total) }}</span>
          <span class="stat-l">Paid this month ({{ stats.paid.count }})</span>
        </NuxtLink>
        <NuxtLink to="/jobs" class="stat">
          <span class="stat-n gold tabular">{{ money(stats.unpaid.total) }}</span>
          <span class="stat-l">Still owed ({{ stats.unpaid.count }})</span>
        </NuxtLink>
      </div>

      <NuxtLink to="/quotes" class="btn ghost block" style="margin-top:6px">All quotes ›</NuxtLink>
    </div>
  </div>
</template>

<style scoped>
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 18px 0 14px; }
@media (max-width: 560px) { .stats { grid-template-columns: 1fr 1fr; } .stats > :first-child { grid-column: 1 / -1; } }
.stat-n.gold { color: var(--gold-ink); }
.today-date { margin: 0 4px 10px; font-weight: 600; }
.unscheduled-alert { margin: var(--space-4) 0; text-decoration: none; }
.alert-sub { font-size: var(--qm-text-sm); font-weight: 500; }
.new-job { border-radius: var(--qm-radius-xl); }
.tjob .when { flex: 0 0 auto; min-width: 84px; white-space: nowrap; font-weight: 700; font-size: var(--qm-text-sm); color: var(--color-primary); }
.stat { display: grid; gap: 2px; text-align: left; background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius); padding: 14px 16px; }
.stat-n { font-size: var(--qm-text-2xl); font-weight: 800; letter-spacing: -.02em; color: var(--navy); }
.stat-n.green { color: var(--green); }
.stat-l { font-size: var(--qm-text-sm); color: var(--ink-3); font-weight: 600; }
</style>
