<script setup lang="ts">
// Today: the daily home (docs/DESIGN-SYSTEM.md §5). What's on today, what
// needs attention, and (owners/admins) the money.
import { money } from '~/utils/helpers'
import { byWindow, dayKey, jobTotal, showJobStatus, splitWindow } from '~/utils/jobs'
import { paidInMonth, unpaidTotals } from '~/utils/payments'
import { jobStatus } from '~/utils/status'

const { state, confirmed } = useStore()
const { can, session } = useSession()

// Money comes from paid invoices only (not approved quotes): every payment
// recorded this month (local time), summed. Recomputed from the data each
// time, so a second payment always moves it.
const stats = computed(() => ({
  waiting: state.quotes.filter((q) => q.status === 'sent').length,
  paid: paidInMonth(state.invoices),
  unpaid: unpaidTotals(state.invoices),
}))
const today = dayKey()
const todaysJobs = computed(() => state.jobs.filter((j) => j.scheduledDate === today && j.status !== 'cancelled').sort(byWindow))
const unscheduledJobs = computed(() => state.jobs.filter((j) => !j.scheduledDate && !['paid', 'cancelled'].includes(j.status)))

const now = new Date()
const dateLine = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
const greeting = computed(() => {
  const h = now.getHours()
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
  const first = (session.member?.displayName || '').trim().split(/\s+/)[0]
  return first ? `${part}, ${first}` : part
})
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
</script>

<template>
  <div class="page today-page" style="padding-top:calc(var(--safe-top) + 16px)">
    <header class="head">
      <div class="head-text">
        <p class="date">{{ dateLine }}</p>
        <h1 class="large-title">Today</h1>
        <p class="hello">{{ greeting }}</p>
      </div>
      <div class="actions">
        <UButton to="/quotes?new=1" size="xl" icon="i-lucide-file-plus" class="act">New quote</UButton>
        <UButton to="/jobs/new" size="xl" color="neutral" variant="outline" icon="i-lucide-calendar-plus" class="act">New job</UButton>
      </div>
    </header>

    <NuxtLink v-if="unscheduledJobs.length" to="/jobs#unscheduled" class="attention" role="status">
      <span class="att-ico"><UIcon name="i-lucide-calendar-x" class="size-5" /></span>
      <span class="grow">
        <strong>{{ unscheduledJobs.length }} job{{ unscheduledJobs.length === 1 ? '' : 's' }} need{{ unscheduledJobs.length === 1 ? 's' : '' }} scheduling</strong>
        <span class="att-sub">Add a date and assignee so the work doesn’t fall through the cracks.</span>
      </span>
      <UIcon name="i-lucide-chevron-right" class="size-5 chev" />
    </NuxtLink>

    <section aria-labelledby="sched-h">
      <div class="sec-head">
        <h2 id="sched-h">Schedule <span class="count">{{ todaysJobs.length }}</span></h2>
        <NuxtLink to="/jobs" class="sec-link">All jobs ›</NuxtLink>
      </div>
      <div class="list" data-testid="todays-jobs">
        <NuxtLink v-for="j in todaysJobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row tjob">
          <span class="when tabular">
            <template v-if="j.arrivalWindow">
              <span class="t-start">{{ splitWindow(j.arrivalWindow).start }}</span>
              <span v-if="splitWindow(j.arrivalWindow).end" class="t-end">{{ splitWindow(j.arrivalWindow).end }}</span>
            </template>
            <span v-else class="t-any">Any time</span>
          </span>
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ j.customer.name || 'No name' }}</strong>
            <span class="sub" style="display:block">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</span>
          </span>
          <span class="trail">
            <span v-if="can.revenue" class="tabular amt">{{ money(jobTotal(j)) }}</span>
            <StatusBadge v-if="showJobStatus(j)" :status="jobStatus(j)" />
          </span>
        </NuxtLink>
        <div v-if="!todaysJobs.length" class="list-row none">
          <UIcon name="i-lucide-sun" class="size-5" />
          <span class="grow">No jobs scheduled today.</span>
          <NuxtLink v-if="unscheduledJobs.length" to="/jobs#unscheduled" class="none-link">See unscheduled ›</NuxtLink>
        </div>
      </div>
    </section>

    <section v-if="can.revenue" aria-labelledby="money-h">
      <div class="sec-head">
        <h2 id="money-h">This month</h2>
        <NuxtLink to="/quotes" class="sec-link">All quotes ›</NuxtLink>
      </div>
      <div class="tiles">
        <NuxtLink to="/quotes?status=sent" class="tile">
          <span class="t-ico info"><UIcon name="i-lucide-send" class="size-5" /></span>
          <span class="t-n tabular">{{ confirmed ? stats.waiting : '…' }}</span>
          <span class="t-l">Waiting on customer</span>
        </NuxtLink>
        <NuxtLink to="/jobs" class="tile">
          <span class="t-ico good"><UIcon name="i-lucide-banknote" class="size-5" /></span>
          <span class="t-n tabular" data-testid="paid-this-month">{{ confirmed ? money(stats.paid.total) : '…' }}</span>
          <span class="t-l">{{ confirmed ? `Paid this month · ${plural(stats.paid.count, 'payment', 'payments')}` : 'Paid this month · updating…' }}</span>
        </NuxtLink>
        <NuxtLink to="/jobs" class="tile">
          <span class="t-ico warn"><UIcon name="i-lucide-receipt" class="size-5" /></span>
          <span class="t-n tabular">{{ confirmed ? money(stats.unpaid.total) : '…' }}</span>
          <span class="t-l">{{ confirmed ? `Still owed · ${plural(stats.unpaid.count, 'invoice', 'invoices')}` : 'Still owed · updating…' }}</span>
        </NuxtLink>
      </div>
    </section>
    <NuxtLink v-else to="/quotes" class="sec-link solo">All quotes ›</NuxtLink>
  </div>
</template>

<style scoped>
.head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 14px; margin-bottom: 18px; }
.head-text { min-width: 0; }
.date { margin: 8px 4px 0; font-size: var(--text-md); font-weight: 600; color: var(--ink-3); }
.head .large-title { margin: 0 4px; }
.hello { margin: 2px 4px 0; color: var(--ink-2); font-weight: 500; }
.actions { display: flex; gap: 10px; }
@media (max-width: 560px) { .actions { width: 100%; } .act { flex: 1; justify-content: center; } }

.attention {
  display: flex; align-items: center; gap: 12px; padding: 14px 16px; margin-bottom: 18px; border-radius: var(--qm-radius-lg);
  background: var(--color-warning-container); color: var(--color-on-warning-container); border: 1px solid var(--color-warning-outline);
}
.att-ico { flex: 0 0 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: var(--color-surface); color: var(--color-warning); }
.attention .grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
.att-sub { font-size: var(--qm-text-sm); font-weight: 500; }
.chev { flex: 0 0 auto; opacity: .7; }

section { margin-bottom: 22px; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; margin: 0 4px 8px; }
.sec-head h2 { font-size: var(--qm-text-xl); font-weight: 700; display: flex; align-items: center; gap: 8px; }
.count { background: var(--navy-soft); color: var(--ui-primary); border-radius: var(--radius-full); padding: 1px 9px; font-size: var(--qm-text-sm); font-weight: 700; }
.sec-link { color: var(--blue); font-weight: 600; font-size: var(--text-body); min-height: 44px; display: inline-flex; align-items: center; }
.sec-link.solo { margin: 0 4px; }

.tjob .when { flex: 0 0 52px; width: 52px; display: grid; gap: 2px; line-height: 1.15; font-size: var(--qm-text-sm); white-space: nowrap; }
.t-start { font-weight: 700; color: var(--ink); }
.t-end, .t-any { font-weight: 500; color: var(--ink-3); }
.t-any { font-size: var(--qm-text-xs); }
.trail { display: grid; justify-items: end; gap: 4px; flex: 0 0 auto; }
.amt { font-weight: 700; font-size: 15px; }
.none { gap: 10px; color: var(--ink-3); }
.none .grow { flex: 1; min-width: 0; }
.none-link { color: var(--blue); font-weight: 600; font-size: var(--qm-text-sm); white-space: nowrap; min-height: 44px; display: inline-flex; align-items: center; }

.tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
@media (max-width: 560px) { .tiles { grid-template-columns: 1fr; } }
.tile {
  display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto; column-gap: 12px; align-items: center;
  padding: 12px 14px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 1px solid var(--line); min-width: 0;
}
.tile .t-ico { grid-row: 1 / 3; margin: 0; }
.tile .t-n, .tile .t-l { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tile:active { background: var(--bg); }
.t-ico { width: 38px; height: 38px; border-radius: 10px; display: grid; place-items: center; }
.t-ico.info { background: var(--info-soft); color: var(--info); }
.t-ico.good { background: var(--green-soft); color: var(--green); }
.t-ico.warn { background: var(--gold-soft); color: var(--gold-ink); }
.t-n { font-size: var(--qm-text-xl); line-height: 1.2; font-weight: 800; letter-spacing: -.02em; color: var(--ink); }
.t-l { font-size: var(--qm-text-sm); color: var(--ink-3); font-weight: 600; }
</style>
