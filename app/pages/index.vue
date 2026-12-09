<script setup lang="ts">
// Today: the daily home (docs/DESIGN-SYSTEM.md §5). What's on today, what
// needs attention, and (owners/admins) the money.
import { money } from '~/utils/helpers'
import { dayKey, jobTotal, showJobStatus } from '~/utils/jobs'
import { navigateUrl, nextUpJob, todaysJobsFor } from '~/utils/myDay'
import { callUrl } from '~/utils/phone'
import { paidInMonth, unpaidTotals } from '~/utils/payments'
import { jobStatus } from '~/utils/status'

const { state, confirmed } = useStore()
const { can, session } = useSession()
const route = useRoute()
const router = useRouter()

// Money comes from paid invoices only (not approved quotes): every payment
// recorded this month (local time), summed. Recomputed from the data each
// time, so a second payment always moves it.
const stats = computed(() => ({
  waiting: state.quotes.filter((q) => q.status === 'sent').length,
  paid: paidInMonth(state.invoices),
  unpaid: unpaidTotals(state.invoices),
}))
const today = dayKey()
// My Day (#148): techs only ever see their own jobs; owners/admins see everyone
// by default and can switch to "Mine". Matched by user id, never by name.
const isTech = computed(() => session.member?.role === 'tech')
// The address follows the filter, so Back and a reload keep Mine. A fresh visit to `/` stays on Everyone.
const showMine = ref(route.query.mine === '1')
watch(showMine, (on) => router.replace({ query: { ...route.query, mine: on ? '1' : undefined } }))
const mineOnly = computed(() => isTech.value || showMine.value)
const todaysJobs = computed(() => todaysJobsFor(state.jobs, today, { mineOnly: mineOnly.value, userId: session.member?.userId }))
const nextUp = computed(() => (mineOnly.value ? nextUpJob(todaysJobs.value) : undefined))
// Everything assigned to this person today is finished (not the same as "no jobs").
const allDone = computed(() => mineOnly.value && todaysJobs.value.length > 0 && !nextUp.value)
const restJobs = computed(() => todaysJobs.value.filter((j) => j.id !== nextUp.value?.id))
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

    <NuxtLink v-if="unscheduledJobs.length && !isTech" to="/jobs#unscheduled" class="attention" role="status">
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
      <div v-if="!isTech" class="seg" role="group" aria-label="Which jobs">
        <button type="button" :aria-pressed="!showMine" :class="{ on: !showMine }" @click="showMine = false">Everyone</button>
        <button type="button" :aria-pressed="showMine" :class="{ on: showMine }" @click="showMine = true">Mine</button>
      </div>
      <div v-if="nextUp" class="next" data-testid="next-up">
        <NuxtLink :to="`/jobs/${nextUp.id}`" class="next-main">
          <span class="next-k">Next up<template v-if="nextUp.status === 'in_progress'"> · In progress</template></span>
          <strong class="next-name">{{ nextUp.customer.name || 'No name' }}</strong>
          <span class="next-when">{{ nextUp.arrivalWindow || 'Any time' }}</span>
          <span v-if="nextUp.serviceAddress" class="next-addr">{{ nextUp.serviceAddress }}</span>
        </NuxtLink>
        <div v-if="navigateUrl(nextUp.serviceAddress) || callUrl(nextUp.customer.phone)" class="next-acts">
          <a v-if="navigateUrl(nextUp.serviceAddress)" :href="navigateUrl(nextUp.serviceAddress)" target="_blank" rel="noopener" class="next-btn"><UIcon name="i-lucide-navigation" class="size-5" />Navigate</a>
          <a v-if="callUrl(nextUp.customer.phone)" :href="callUrl(nextUp.customer.phone)" class="next-btn alt"><UIcon name="i-lucide-phone" class="size-5" />Call</a>
        </div>
      </div>
      <div v-if="allDone" class="done" data-testid="all-done" role="status">
        <UIcon name="i-lucide-circle-check-big" class="size-6" />
        <span class="grow"><strong>All done for today</strong><span class="done-sub">Nice work. Every job on your list is finished.</span></span>
      </div>
      <div class="list" data-testid="todays-jobs">
        <NuxtLink v-for="j in (nextUp ? restJobs : todaysJobs)" :key="j.id" :to="`/jobs/${j.id}`" class="list-row tjob">
          <JobTime :window="j.arrivalWindow" />
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ j.customer.name || 'No name' }}</strong>
            <span class="sub" style="display:block">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</span>
          </span>
          <span class="trail">
            <span v-if="can.revenue" class="tabular amt">{{ money(jobTotal(j)) }}</span>
            <StatusBadge v-if="showJobStatus(j)" :status="jobStatus(j)" />
          </span>
        </NuxtLink>
        <div v-if="!todaysJobs.length" class="list-row none" data-testid="no-jobs">
          <UIcon name="i-lucide-sun" class="size-5" />
          <span class="grow">{{ mineOnly ? 'No jobs assigned to you today' : 'No jobs scheduled today.' }}</span>
          <NuxtLink v-if="unscheduledJobs.length && !isTech" to="/jobs#unscheduled" class="none-link">See unscheduled ›</NuxtLink>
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

.seg { display: flex; gap: 4px; padding: 3px; margin-bottom: 10px; border-radius: var(--qm-radius-lg); background: var(--navy-soft); }
.seg button { flex: 1; min-height: 44px; border-radius: var(--qm-radius-lg); font-weight: 600; color: var(--ink-2); }
.seg button.on { background: var(--color-surface); color: var(--ink); box-shadow: 0 1px 2px rgb(0 0 0 / .12); }
.next { margin-bottom: 12px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 2px solid var(--ui-primary); overflow: hidden; }
.next-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; padding: 14px 16px 10px; }
.next-k { font-size: var(--qm-text-sm); font-weight: 700; color: var(--ui-primary); text-transform: uppercase; letter-spacing: .04em; }
.next-name, .next-addr, .next-when { overflow-wrap: anywhere; }
.next-name { font-size: var(--qm-text-xl); font-weight: 800; }
.next-when { font-weight: 600; color: var(--ink-2); }
.next-addr { color: var(--ink-3); }
.next-acts { display: flex; gap: 10px; padding: 0 16px 14px; }
.next-btn { flex: 1; min-width: 0; min-height: 48px; display: inline-flex; align-items: center; justify-content: center; gap: 8px; border-radius: var(--qm-radius-lg); font-weight: 700; text-align: center; background: var(--ui-primary); color: var(--ui-bg); transition: filter .12s, transform .12s; -webkit-tap-highlight-color: transparent; }
.next-btn:active { filter: brightness(.82); transform: scale(.97); }
.next-btn:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.next-btn.alt { background: var(--navy-soft); color: var(--ui-primary); }
.next-btn.alt:active { filter: brightness(.9); }
@media (hover: hover) { .next-btn:hover { filter: brightness(.92); } }
.done { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; padding: 14px 16px; border-radius: var(--qm-radius-lg); background: var(--green-soft); color: var(--green); }
.done .grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
.done strong { font-size: var(--qm-text-lg); }
.done-sub { color: var(--ink-2); font-size: var(--qm-text-sm); font-weight: 500; }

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
