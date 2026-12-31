<script setup lang="ts">
// Today: the daily home (docs/DESIGN-SYSTEM.md §5) and the command center (#136).
// One headline number, round quick actions, then attention cards that only
// appear when something needs a decision. My Day (#148) stays the tech mode:
// own assigned jobs only, matched by user id, Next up with Navigate and Call.
import { money } from '~/utils/helpers'
import { dayKey, formatArrivalWindow, jobTotal } from '~/utils/jobs'
import { navigateUrl, nextUpJob, todaysJobsFor } from '~/utils/myDay'
import type { SupabaseClient } from '@supabase/supabase-js'
import { mapOpenJobRows, type OpenJobView } from '~/utils/openJobs'
import { callUrl, textUrl } from '~/utils/phone'
import { paidInMonth, unpaidTotals } from '~/utils/payments'
import { jobStatus } from '~/utils/status'
import { homeLabel } from '~/utils/homeLabel'
import type { StripeStatus } from '~/utils/stripeConnectStatus'
import { listFollowUps, quoteFollowUpEnabled } from '~/utils/quoteFollowUp'
import { tuneUpEnabled } from '~/utils/tuneUp'
import { attentionCards, invoicesForMoney, payableInvoices, quickActions, todayHero, unscheduledJobs, waitingQuotes } from '~/utils/todayHome'
import { todayEmptyCopy } from '~/utils/emptyState'
import { presentPerson } from '~/utils/presentPerson'
import { formatJobAssignees, writeJobAssignees } from '~/utils/jobAssignees'

const { state, confirmed, sync } = useStore()
const { can, session } = useSession()
const { show: openSearch } = useCommandPalette()
const api = useApi()
const toast = useAppToast()
const supabase: SupabaseClient = useSupabaseClient()
const route = useRoute()
const router = useRouter()

const quotes = computed(() => Array.isArray(state.quotes) ? state.quotes : [])
const jobs = computed(() => Array.isArray(state.jobs) ? state.jobs : [])
const moneyInvoices = computed(() => invoicesForMoney(state.invoices))

// Money comes from paid invoices only (not approved quotes): every payment
// recorded this month (local time), summed. Recomputed from the data each
// time, so a second payment always moves it.
const stats = computed(() => ({
  waiting: waitingQuotes(quotes.value),
  paid: paidInMonth(moneyInvoices.value),
  unpaid: unpaidTotals(moneyInvoices.value),
}))
const today = dayKey()
// My Day (#148): techs see only jobs assigned to them, matched by user id,
// never by name. Unassigned jobs stay off this screen. Owners and admins see
// everyone by default and can switch to "Mine".
// Which jobs a tech sees follows the role, not the label. The label is text only.
const isTech = computed(() => session.member?.role === 'tech')
const pageTitle = computed(() => homeLabel(session.member?.role))
// The address follows the filter, so Back and a reload keep Mine. A fresh visit to `/` stays on Everyone.
// Back from Stripe setup that started on Today: refresh status here, say so once, clear ?stripe.
const stripeApi = useApi()
const { handle: handleStripeReturn } = useStripeReturn(async () => {
  try { return await stripeApi<StripeStatus>(`/api/stripe/connect/status?orgId=${encodeURIComponent(session.member!.orgId)}`, 'GET') } catch { return null }
})
// The member may load after mount, so wait for owner/admin before handling the return (once).
// Only registered on a Stripe return, so every other visit (and every tech) does nothing extra.
// Runs after mount, like the Settings card, so the toaster is up before the toast is added.
// Not gated on the stripeConnect flag: Today is the prerendered route, so the
// payload it ships carries the flag as it was at BUILD time, while every other
// page is served the runtime value. With the flag set only at runtime (the e2e
// server does exactly that), a flag check here would never pass on Today while
// /settings works. The ?stripe=return URL is itself the gate: it only appears
// after Stripe sends the user back, and onboarding can only be started from a
// page where the flag shows the card. The status endpoint still enforces
// owner/admin on the server.
if (route.query.stripe === 'return') {
  let handled = false
  const runStripeReturn = () => {
    if (handled || !can.manage) return
    handled = true
    void handleStripeReturn()
  }
  onMounted(runStripeReturn)
  watch(() => can.manage, runStripeReturn)
}

const showMine = ref(route.query.mine === '1')
watch(showMine, (on) => router.replace({ query: { ...route.query, mine: on ? '1' : undefined } }))
const mineOnly = computed(() => isTech.value || showMine.value)
const todaysJobs = computed(() => todaysJobsFor(jobs.value, today, {
  mineOnly: mineOnly.value,
  userId: session.member?.userId,
}))
const officeToday = computed(() => todaysJobsFor(jobs.value, today, { mineOnly: false }))
// Next Up is the field hero for techs and for owners on Everyone or Mine.
const nextUp = computed(() => nextUpJob(todaysJobs.value))
// Everything on this list today is finished (not the same as "no jobs").
const allDone = computed(() => todaysJobs.value.length > 0 && !nextUp.value)
const restJobs = computed(() => todaysJobs.value.filter((j) => j.id !== nextUp.value?.id))
const scheduleRows = computed(() => (nextUp.value ? restJobs.value : todaysJobs.value))
const unscheduled = computed(() => unscheduledJobs(jobs.value))
const hero = computed(() => todayHero({
  revenue: can.revenue,
  waiting: stats.value.waiting,
  jobsToday: isTech.value ? todaysJobs.value.length : officeToday.value.length,
  nextWindow: nextUp.value?.arrivalWindow,
}))
const actions = computed(() => quickActions({
  manage: can.manage,
  revenue: can.revenue,
  unpaidIds: payableInvoices(state.invoices).map((i) => i.id),
}))
const followUps = computed(() => listFollowUps(
  quotes.value,
  (q) => state.activity[q.id],
  Date.now(),
  {
    orgId: session.member?.orgId ?? '',
    role: session.member?.role ?? '',
    userId: session.member?.userId ?? '',
    // Quote sync already gives a tech every company quote. The list matches that.
    companyQuotes: true,
  },
  quoteFollowUpEnabled(state.settings),
))
const myMonth = ref<{ jobsDone: number, invoiced: number } | null>(null)
const myMonthError = ref('')
async function loadMyMonth() {
  const member = session.member
  if (!member || member.role !== 'tech') {
    myMonth.value = null
    myMonthError.value = ''
    return
  }
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const params = new URLSearchParams({ tz, orgId: member.orgId })
    const result = await api<{ jobsDone?: number, invoiced?: number, cost?: unknown, grossProfit?: unknown }>(`/api/reports/my-month?${params}`, 'GET')
    myMonth.value = {
      jobsDone: Number(result.jobsDone) || 0,
      invoiced: Number(result.invoiced) || 0,
    }
    myMonthError.value = ''
  } catch (e) {
    myMonth.value = null
    myMonthError.value = e instanceof Error && e.message ? e.message : 'Could not load this month'
  }
}
watch(() => [session.member?.orgId, session.member?.role, session.member?.userId], () => { void loadMyMonth() }, { immediate: true })

const tuneUpCount = ref(0)
async function loadTuneUps() {
  const member = session.member
  if (!member || isTech.value || !tuneUpEnabled(state.settings)) {
    tuneUpCount.value = 0
    return
  }
  try {
    const result = await api<{ rows?: unknown[] }>(`/api/tune-up/list?orgId=${encodeURIComponent(member.orgId)}`, 'GET')
    tuneUpCount.value = Array.isArray(result.rows) ? result.rows.length : 0
  } catch {
    tuneUpCount.value = 0
  }
}
watch(() => [session.member?.orgId, session.member?.role, state.settings.tuneUpList, state.settings.tuneUpIntervalMonths], () => { void loadTuneUps() }, { immediate: true })
const cards = computed(() => attentionCards({
  office: !isTech.value,
  unscheduled: unscheduled.value.length,
  waiting: stats.value.waiting,
  needsFollowUp: followUps.value.opened.length + followUps.value.never.length,
  tuneUps: tuneUpCount.value,
  garage: session.member?.trade !== 'other',
}))

const now = new Date()
const dateLine = now.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }).toUpperCase()
const nextTel = computed(() => nextUp.value ? callUrl(nextUp.value.customer?.phone || '') : '')
const nextSms = computed(() => nextUp.value ? textUrl(nextUp.value.customer?.phone || '') : '')
const nextMap = computed(() => nextUp.value ? navigateUrl(nextUp.value.serviceAddress) : '')
const nextHint = computed(() => {
  const j = nextUp.value
  if (!j) return ''
  return (j.description || '').trim()
})
const railFor = (c: { id: string }) => {
  if (c.id === 'schedule' || c.id === 'tune-up') return 'warn'
  return 'info'
}
const iconFor = (c: { id: string }) => {
  if (c.id === 'schedule') return 'i-lucide-calendar-clock'
  if (c.id === 'tune-up') return 'i-lucide-wrench'
  return 'i-lucide-file-clock'
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const customerName = (j: { customer?: { name?: string }, customerId?: string }) => {
  const saved = j.customerId && Array.isArray(state.customers)
    ? state.customers.find((c) => c.id === j.customerId)
    : undefined
  return presentPerson(saved?.name || j.customer?.name, 'No name')
}
/** Price only when the job actually has a line-item list. A missing list is not $0. */
const rowTotal = (j: { items?: unknown }) => Array.isArray(j.items)
  ? jobTotal({ items: j.items.filter((i) => !!i && typeof i === 'object') })
  : null
const rowTotalLabel = (j: { items?: unknown }) => {
  if (!can.revenue) return null
  const n = rowTotal(j)
  return n == null ? null : money(n)
}
const rowMeta = (j: { serviceAddress?: string, assigneeName?: string, assigneeNames?: string[], assigneeId?: string, assigneeIds?: string[] }) =>
  [j.serviceAddress, presentPerson(formatJobAssignees(j, ''))].filter(Boolean).join(' · ')
const badgeFor = (j: { status?: string, scheduledDate?: string }) => {
  if (!j?.status || j.status === 'scheduled') return undefined
  return jobStatus(j as Parameters<typeof jobStatus>[0])
}
const todayEmpty = computed(() => todayEmptyCopy({
  tech: isTech.value,
  mineOnly: mineOnly.value,
  unscheduled: unscheduled.value.length,
}))
function runTodayEmptyAction() {
  if (todayEmpty.value.action?.label === 'Show everyone') showMine.value = false
}

// Open jobs (#400): only when the company switch is on, and only for a tech.
const showOpen = computed(() => isTech.value && sync.status.techClaimEnabled === true)
const openRows = ref<OpenJobView[]>([])
const openNote = ref('')
const openLoaded = ref(false)
const claimingId = ref('')
let openLoad = 0
async function loadOpen() {
  if (!showOpen.value || !session.member) {
    openRows.value = []
    openLoaded.value = false
    return
  }
  const id = ++openLoad
  const { data, error } = await supabase.rpc('list_open_jobs', { p_org_id: session.member.orgId })
  if (id !== openLoad || !showOpen.value) return
  if (error) {
    openRows.value = []
    openLoaded.value = true
    if (!openNote.value) openNote.value = navigator.onLine ? 'Couldn’t load open jobs.' : 'You’re offline. Open jobs need a connection.'
    return
  }
  const rows = Array.isArray(data) ? data as { id?: string, data?: unknown }[] : []
  openRows.value = mapOpenJobRows(rows, today)
  openLoaded.value = true
}
watch([showOpen, () => sync.status.lastSynced, () => session.member?.orgId], () => { void loadOpen() }, { immediate: true })
async function claimJob(id: string) {
  if (!session.member || claimingId.value) return
  claimingId.value = id
  openNote.value = ''
  try {
    await api<{ job: { assigneeName?: string } }>('/api/jobs/claim', 'POST', { orgId: session.member.orgId, jobId: id })
    const local = state.jobs.find((j) => j.id === id)
    if (local) {
      writeJobAssignees(local, [session.member.userId], [session.member.displayName])
    }
    toast.show('You claimed this job')
    void sync.run()
  } catch (e) {
    const message = (e as Error).message || 'Could not claim this job'
    openNote.value = message
    toast.show(message)
  } finally {
    claimingId.value = ''
    await loadOpen()
  }
}
</script>

<template>
  <div class="page today-page" style="padding-top:calc(var(--safe-top) + 12px)">
    <header class="head">
      <div class="head-text">
        <p class="date">{{ dateLine }}</p>
        <h1 class="large-title">{{ pageTitle }}</h1>
      </div>
      <div class="head-acts">
        <button type="button" class="search-icon" data-testid="global-search" aria-label="Search customers, quotes, jobs" @click="openSearch">
          <UIcon name="i-lucide-search" class="size-5" />
        </button>
        <NuxtLink to="/jobs/new" class="new-job" data-testid="header-new-job">+ New job</NuxtLink>
      </div>
    </header>
    <button type="button" class="search-launch" data-testid="global-search-wide" @click="openSearch">
      <UIcon name="i-lucide-search" class="size-5" />
      <span class="search-ph">Search customers, quotes, jobs</span>
      <kbd class="search-kbd">⌘K</kbd>
    </button>
    <SignupAppPrompt />

    <div class="today-grid">
      <div class="today-main">
        <div v-if="nextUp" class="next" :class="{ live: nextUp.status === 'in_progress' }" data-testid="next-up">
          <NuxtLink :to="`/jobs/${nextUp.id}`" class="next-main">
            <span class="next-top">
              <span class="next-k">Next up<template v-if="nextUp.status === 'in_progress'"> · In progress</template></span>
              <span class="next-when tabular">{{ formatArrivalWindow(nextUp.arrivalWindow) || 'Any time' }}</span>
            </span>
            <strong class="next-name">{{ customerName(nextUp) }}</strong>
            <span v-if="nextUp.serviceAddress" class="next-addr">{{ nextUp.serviceAddress }}</span>
            <span v-if="nextHint" class="next-hint">{{ nextHint }}</span>
          </NuxtLink>
          <div class="next-acts">
            <a v-if="nextMap" :href="nextMap" target="_blank" rel="noopener" class="next-btn"><UIcon name="i-lucide-navigation" class="size-5 shrink-0" />Navigate</a>
            <a v-if="nextTel" :href="nextTel" class="next-btn alt"><UIcon name="i-lucide-phone" class="size-5 shrink-0" />Call</a>
            <a v-if="nextSms" :href="nextSms" class="next-btn alt"><UIcon name="i-lucide-message-square" class="size-5 shrink-0" />Text</a>
            <NuxtLink v-if="!nextMap || !nextTel || !nextSms" :to="`/jobs/${nextUp.id}`" class="next-btn" :class="{ alt: !!nextMap }">Open</NuxtLink>
          </div>
        </div>
        <div v-else-if="allDone" class="done" data-testid="all-done" role="status">
          <UIcon name="i-lucide-circle-check-big" class="size-6" />
          <span class="grow"><strong>All done for today</strong><span class="done-sub">Nice work. Every job on your list is finished.</span></span>
        </div>

        <section aria-labelledby="sched-h">
          <div class="sec-head">
            <h2 id="sched-h">Schedule <span class="count tabular">{{ todaysJobs.length }}</span></h2>
            <NuxtLink to="/jobs" class="sec-link">All jobs ›</NuxtLink>
          </div>
          <div v-if="!isTech" class="seg" role="group" aria-label="Which jobs">
            <button type="button" :aria-pressed="!showMine" :class="{ on: !showMine }" @click="showMine = false">Everyone</button>
            <button type="button" :aria-pressed="showMine" :class="{ on: showMine }" @click="showMine = true">Mine</button>
          </div>
          <div data-testid="todays-jobs">
            <div v-if="scheduleRows.length" class="job-list">
              <JobRow
                v-for="j in scheduleRows"
                :key="j.id"
                :to="`/jobs/${j.id}`"
                :name="customerName(j)"
                :meta="rowMeta(j)"
                :window="j.arrivalWindow"
                :total="rowTotalLabel(j)"
                :status="badgeFor(j)"
              />
            </div>
            <p v-else-if="todaysJobs.length" class="sched-note">No other stops today</p>
            <EmptyState
              v-else
              :icon="todayEmpty.icon"
              :title="todayEmpty.title"
              data-testid="no-jobs"
            >
              {{ todayEmpty.body }}
              <template v-if="todayEmpty.action" #action>
                <UButton
                  v-if="todayEmpty.action.to"
                  :to="todayEmpty.action.to"
                  size="xl"
                  icon="i-lucide-calendar-plus"
                >{{ todayEmpty.action.label }}</UButton>
                <UButton
                  v-else
                  size="xl"
                  color="neutral"
                  variant="outline"
                  @click="runTodayEmptyAction"
                >{{ todayEmpty.action.label }}</UButton>
              </template>
            </EmptyState>
          </div>
        </section>
      </div>

      <div class="today-side">
        <section
          class="hero" data-testid="today-hero" :aria-busy="!confirmed"
          :aria-labelledby="confirmed && hero.showCount ? 'hero-label' : undefined"
          :aria-label="confirmed && hero.showCount ? undefined : (confirmed ? hero.label : 'Checking what’s saved on this device')"
        >
          <template v-if="confirmed">
            <p v-if="hero.showCount" id="hero-label" class="hero-k">{{ hero.label }}</p>
            <p v-if="hero.showCount" class="hero-n tabular" data-testid="today-hero-value">{{ hero.value }}</p>
            <p v-else class="hero-n hero-word" data-testid="today-hero-value">{{ hero.label }}</p>
            <p class="hero-d">{{ hero.detail }}</p>
          </template>
          <template v-else>
            <span class="hero-skel" data-testid="today-hero-pending" aria-hidden="true"></span>
            <p class="hero-d">Checking what’s saved on this device</p>
          </template>
        </section>

        <section v-if="cards.length" class="needs" data-testid="attention-cards" aria-label="Needs attention">
          <article
            v-for="c in cards"
            :key="c.id"
            class="need-row"
            :class="railFor(c)"
            :data-testid="`attention-${c.id}`"
          >
            <UIcon :name="iconFor(c)" class="size-5 need-ico" />
            <span class="need-copy">
              <strong>{{ c.title }}</strong>
            </span>
            <NuxtLink :to="c.to" class="need-act">{{ c.action }}</NuxtLink>
            <span class="need-chev" aria-hidden="true">›</span>
          </article>
        </section>

        <GettingStarted v-if="!isTech && confirmed" />

        <nav class="quick" data-testid="quick-actions" aria-label="Quick actions">
          <NuxtLink v-for="a in actions" :key="a.id" :to="a.to" class="qact" :data-testid="`quick-${a.id}`">
            <span class="qball"><UIcon :name="a.icon" class="size-6" /></span>
            <span class="qlabel">{{ a.label }}</span>
          </NuxtLink>
        </nav>

        <section v-if="showOpen" aria-labelledby="open-h" data-testid="open-jobs">
          <div class="sec-head">
            <h2 id="open-h">Open jobs <span class="count tabular">{{ openLoaded ? openRows.length : '…' }}</span></h2>
          </div>
          <p v-if="openNote" class="open-note" role="alert">{{ openNote }}</p>
          <div class="job-list">
            <div v-for="j in openRows" :key="j.id" class="open-row" :data-testid="`open-job-${j.id}`">
              <NuxtLink :to="`/jobs/${j.id}`" class="grow open-link">
                <strong class="ellipsis">{{ j.customerName }}</strong>
                <span class="sub">{{ j.when }}</span>
                <span v-if="j.serviceAddress" class="sub">{{ j.serviceAddress }}</span>
                <span v-if="j.description" class="sub">{{ j.description }}</span>
              </NuxtLink>
              <button type="button" class="claim-btn" :disabled="!!claimingId" :aria-label="`Claim job for ${j.customerName}`" @click="claimJob(j.id)">
                {{ claimingId === j.id ? 'Claiming…' : 'Claim' }}
              </button>
            </div>
            <div v-if="openLoaded && !openRows.length" class="open-row none" data-testid="no-open-jobs">
              <UIcon name="i-lucide-inbox" class="size-5" />
              <span class="grow">No open jobs right now</span>
            </div>
          </div>
        </section>

        <section v-if="isTech" aria-labelledby="my-month-h" data-testid="my-month">
          <div class="sec-head">
            <h2 id="my-month-h">My month</h2>
          </div>
          <p v-if="myMonthError" class="open-note" role="alert">{{ myMonthError }}</p>
          <div class="metrics-wrap">
            <div class="metrics my-month-metrics">
              <div class="metric tile">
                <span class="t-n tabular" data-testid="my-jobs-done">{{ myMonth ? myMonth.jobsDone : '…' }}</span>
                <span class="t-l">My jobs done</span>
              </div>
              <div class="metric tile">
                <span class="t-n tabular" data-testid="my-invoiced">{{ myMonth ? money(myMonth.invoiced) : '…' }}</span>
                <span class="t-l">Invoiced this month</span>
              </div>
            </div>
          </div>
        </section>
        <section v-if="can.revenue" aria-labelledby="money-h">
          <div class="sec-head">
            <h2 id="money-h">This month</h2>
            <NuxtLink to="/quotes" class="sec-link">All quotes ›</NuxtLink>
          </div>
          <div class="metrics-wrap">
          <div class="metrics">
            <NuxtLink to="/jobs" class="metric tile">
              <span class="t-n tabular" data-testid="paid-this-month">{{ confirmed ? money(stats.paid.total) : '…' }}</span>
              <span class="t-l">{{ confirmed ? `Paid this month · ${plural(stats.paid.count, 'payment', 'payments')}` : 'Paid this month · updating…' }}</span>
            </NuxtLink>
            <NuxtLink to="/jobs" class="metric tile">
              <span class="t-n tabular">{{ confirmed ? money(stats.unpaid.total) : '…' }}</span>
              <span class="t-l">{{ confirmed ? `Still owed · ${plural(stats.unpaid.count, 'invoice', 'invoices')}` : 'Still owed · updating…' }}</span>
            </NuxtLink>
            <NuxtLink to="/reports" class="metric reports-card" data-testid="reports-card">
              <span class="reports-title">Reports</span>
              <span class="reports-hint">Close rate, ticket, mix</span>
            </NuxtLink>
          </div>
          </div>
        </section>
        <NuxtLink v-else to="/quotes" class="sec-link solo">All quotes ›</NuxtLink>
      </div>
    </div>
  </div>
</template>

<style scoped>
.today-page { min-width: 0; max-width: 1120px; }
.head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  min-height: 44px; margin: 0 0 10px;
}
.head-text { min-width: 0; }
.date {
  margin: 0; font-size: 11px; font-weight: 600; letter-spacing: 0.08em;
  color: var(--sf-ink-3, var(--ink-3)); text-transform: uppercase;
}
.head .large-title {
  margin: 2px 0 0; font-size: 28px; line-height: 1.15; font-weight: 700;
  letter-spacing: -0.025em; color: var(--sf-ink, var(--ink));
}
.head-acts { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.search-icon {
  display: inline-flex; align-items: center; justify-content: center;
  width: 44px; height: 44px; min-width: 44px; min-height: 44px; padding: 0;
  border: 1px solid var(--sf-border, var(--line)); border-radius: 12px;
  background: var(--sf-surface, var(--color-surface)); color: var(--sf-ink-2, var(--ink-2));
}
.search-icon:focus-visible, .search-launch:focus-visible, .new-job:focus-visible {
  outline: 3px solid var(--ui-primary); outline-offset: 2px;
}
.new-job {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 44px; padding: 0 12px; border-radius: 12px;
  background: var(--ui-primary); color: var(--color-on-primary); font-weight: 700; font-size: 14px;
  white-space: nowrap;
}
.search-launch { display: none; }
.search-ph { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.search-kbd {
  display: none; flex: 0 0 auto; padding: 2px 7px; border-radius: 6px;
  border: 1px solid var(--sf-border, var(--line)); background: var(--sf-canvas, var(--bg));
  font: inherit; font-size: 12px; font-weight: 700; color: var(--sf-ink-3, var(--ink-3));
}
@media (hover: hover) and (pointer: fine) {
  .search-kbd { display: inline; }
}
@media (min-width: 768px) {
  .search-icon { display: none; }
  .search-launch {
    display: flex; align-items: center; gap: 10px; width: 100%;
    min-height: 48px; margin: 0 0 14px; padding: 0 14px;
    border: 1px solid var(--sf-border, var(--line)); border-radius: 12px;
    background: var(--sf-surface, var(--color-surface)); color: var(--sf-ink-3, var(--ink-3));
    font: inherit; font-size: 16px; font-weight: 500; text-align: left;
  }
}

.today-grid { display: flex; flex-direction: column; min-width: 0; }
.today-main, .today-side { display: contents; }
.next, .done { order: 1; }
.needs { order: 2; }
.today-main > section { order: 3; }
.hero { order: 4; }
.today-side :deep(.gs) { order: 5; }
.quick { order: 6; }
.today-side > section[data-testid="open-jobs"] { order: 7; }
.today-side > section[aria-labelledby="money-h"] { order: 8; }
.sec-link.solo { order: 9; }

/* iPad portrait: one wide column so the schedule fills the screen. The old
   3/2 split at 768px left a cramped rail and an empty lower half. */
@media (min-width: 768px) and (max-width: 1023px) {
  .today-page { max-width: none; }
  .today-grid { display: flex; flex-direction: column; gap: 4px; }
  .today-main, .today-side { display: contents; }
  .hero { order: 1; }
  .quick { order: 2; }
  .needs { order: 3; }
  .today-side :deep(.gs) { order: 4; }
  .next, .done { order: 5; }
  .today-main > section { order: 6; }
  .today-side > section[data-testid="open-jobs"] { order: 7; }
  .today-side > section[aria-labelledby="money-h"] { order: 8; }
  .sec-link.solo { order: 9; }
}

/* iPad landscape and desktop: schedule on the left, money and actions on the right. */
@media (min-width: 1024px) {
  .today-page { max-width: none; }
  .today-grid {
    display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(280px, 0.8fr);
    gap: 24px; align-items: start;
  }
  .today-main, .today-side { display: flex; flex-direction: column; min-width: 0; }
  .next, .done, .needs, .today-main > section, .hero, .quick,
  .today-side :deep(.gs), .today-side > section, .sec-link.solo { order: 0; }
}

.hero {
  margin: 0 0 14px; padding: 14px 16px;
  background: var(--sf-surface, var(--color-surface));
  border-radius: 16px; box-shadow: var(--sf-panel-edge);
}
.hero-k { margin: 0; font-size: 13px; font-weight: 600; color: var(--sf-ink-3, var(--ink-3)); }
.hero-n {
  margin: 2px 0 0; font-size: 28px; line-height: 1; font-weight: 700;
  letter-spacing: -.03em; color: var(--sf-ink, var(--ink)); max-width: 100%;
  font-variant-numeric: tabular-nums;
}
.hero-word { font-size: 22px; letter-spacing: -.03em; }
.hero-d { margin: 4px 0 0; color: var(--sf-ink-2, var(--ink-2)); font-weight: 500; font-size: 13px; }
.hero-skel {
  display: block; width: 48px; height: 28px; margin-top: 4px; border-radius: var(--qm-radius-md);
  background: var(--navy-soft);
}
@media (prefers-reduced-motion: no-preference) {
  .hero-skel { animation: hero-pulse 1.2s ease-in-out infinite; }
}
@keyframes hero-pulse { 50% { opacity: .45; } }

.quick {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px; margin: 0 0 16px; min-width: 0; max-width: 100%;
  padding: 10px; background: var(--sf-surface, var(--color-surface));
  border-radius: 16px; box-shadow: var(--sf-panel-edge);
}
.qact {
  min-width: 0; min-height: 72px; padding: 8px 6px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  color: var(--sf-ink, var(--ink)); font-size: 13px; font-weight: 600; line-height: 1.2; text-align: center;
  border-radius: 12px; background: var(--sf-canvas, var(--bg));
  -webkit-tap-highlight-color: transparent;
}
.qball {
  width: 44px; height: 44px; border-radius: 12px; display: grid; place-items: center;
  background: color-mix(in srgb, var(--ui-primary) 12%, var(--sf-surface, #fff));
  color: var(--ui-primary);
}
@media (min-width: 768px) and (max-width: 1023px) {
  .quick { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
.qlabel { display: block; max-width: 100%; overflow-wrap: anywhere; }
.qact:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; border-radius: 12px; }

.needs {
  display: flex; flex-direction: column; min-width: 0; margin: 0 0 16px;
  background: var(--sf-surface, var(--color-surface));
  border-radius: 12px; box-shadow: var(--sf-panel-edge);
  overflow: hidden;
}
.need-row {
  display: flex; align-items: center; gap: 10px;
  min-height: 48px; padding: 10px 14px 10px 12px;
  border-bottom: 1px solid var(--sf-border, var(--line));
  border-left: 3px solid transparent; color: inherit;
}
.need-row:last-child { border-bottom: 0; }
.need-row.warn { border-left-color: var(--ui-warning, var(--color-warning)); }
.need-row.info { border-left-color: var(--ui-info, var(--info)); }
.need-ico { flex: 0 0 auto; color: var(--sf-ink-2, var(--ink-2)); }
.need-row.warn .need-ico { color: var(--ui-warning, var(--color-warning)); }
.need-row.info .need-ico { color: var(--ui-info, var(--info)); }
.need-copy { flex: 1; min-width: 0; display: grid; gap: 1px; }
.need-copy strong {
  font-size: 15px; font-weight: 600; line-height: 1.25;
  color: var(--sf-ink, var(--ink));
  white-space: normal; overflow-wrap: anywhere;
}
/* Landscape rail is narrow beside the sidebar. Drop the chevron so the
   full attention label can stay on one line. If a long label still needs
   a second line, it wraps in full instead of clipping. */
@media (min-width: 1024px) {
  .need-chev { display: none; }
}
.need-act {
  flex: 0 0 auto; min-height: 48px; min-width: 48px; padding: 0 4px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 13px; font-weight: 600; color: var(--blue);
}
.need-act:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.need-chev { color: var(--sf-ink-3, var(--ink-3)); font-size: 20px; line-height: 1; }
.need-row:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: -3px; }

section { display: flex; flex-direction: column; align-items: stretch; min-width: 0; margin-bottom: 18px; }
.sec-head {
  display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 12px;
  width: 100%; min-width: 0; min-height: 48px; margin: 0 0 8px;
}
.sec-head h2 { min-width: 0; margin: 0; font-size: 20px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
.count {
  color: var(--sf-ink-3, var(--ink-3)); font-size: 13px; font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.sec-link { flex: 0 0 auto; white-space: nowrap; color: var(--blue); font-weight: 600; font-size: 15px; min-height: 48px; display: inline-flex; align-items: center; }
.sec-link.solo { margin: 0 4px; }

.seg {
  display: flex; flex-flow: row nowrap; align-items: stretch; width: 100%; min-width: 0; box-sizing: border-box;
  gap: 4px; padding: 3px; margin-bottom: 10px; border-radius: 12px; background: var(--sf-surface-2, var(--navy-soft));
}
.seg button { flex: 1 1 0; min-width: 0; height: 48px; min-height: 48px; margin: 0; border-radius: 10px; font-weight: 600; color: var(--sf-ink-2, var(--ink-2)); }
.seg button.on { background: var(--sf-surface, var(--color-surface)); color: var(--sf-ink, var(--ink)); box-shadow: var(--sf-panel-edge); }

.next {
  margin: 0 0 14px; border-radius: 16px; background: var(--sf-surface, var(--color-surface));
  box-shadow: var(--sf-panel-edge); overflow: hidden;
  border-left: 3px solid var(--ui-primary);
}
.next.live { border-left-color: var(--ui-success, var(--color-success)); }
.next-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; padding: 14px 16px 10px; }
.next-top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 10px; min-width: 0; }
.next-k {
  font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--ui-primary);
}
.next.live .next-k { color: var(--ui-success, var(--color-success)); }
.next-when { flex: 1 1 8rem; min-width: 0; font-size: 15px; font-weight: 700; color: var(--sf-ink, var(--ink)); font-variant-numeric: tabular-nums; white-space: normal; overflow-wrap: anywhere; text-align: right; }
.next-name {
  font-size: 20px; font-weight: 700; line-height: 1.25; color: var(--sf-ink, var(--ink));
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.next-addr, .next-hint {
  font-size: 15px; color: var(--sf-ink-2, var(--ink-2));
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.next-hint { font-size: 13px; }
.next-acts { display: flex; gap: 8px; padding: 0 12px 12px; }
.next-btn {
  flex: 1; min-width: 0; min-height: 48px; height: 48px;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border-radius: 12px; font-weight: 700; font-size: 14px; text-align: center;
  background: var(--ui-primary); color: var(--color-on-primary);
  -webkit-tap-highlight-color: transparent;
}
.next-btn :deep(svg),
.next-btn :deep(.iconify) { flex: 0 0 auto; width: 20px; height: 20px; }
.next-btn:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.next-btn.alt { background: var(--sf-surface-2, var(--navy-soft)); color: var(--sf-ink, var(--ink)); }
.done { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; padding: 14px 16px; border-radius: 16px; background: var(--green-soft); color: var(--green); }
.done .grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
.done strong { font-size: 17px; }
.done-sub { color: var(--sf-ink-2, var(--ink-2)); font-size: 13px; font-weight: 500; }

.job-list {
  min-width: 0; max-width: 100%;
  background: var(--sf-surface, var(--color-surface));
  border-radius: 12px; box-shadow: var(--sf-panel-edge); overflow: hidden;
}
.open-row {
  display: flex; align-items: center; gap: 10px;
  min-height: 64px; padding: 12px 14px;
  border-bottom: 1px solid var(--sf-border, var(--line));
}
.open-row:last-child { border-bottom: 0; }
.open-row .grow { flex: 1; min-width: 0; }
.open-row .sub { display: block; font-size: 13px; color: var(--sf-ink-2, var(--ink-2)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.none { color: var(--sf-ink-3, var(--ink-3)); }
.open-note { margin: 0 0 8px; color: var(--sf-ink-2, var(--ink-2)); font-weight: 600; }
.open-link { display: grid; align-content: center; min-height: 44px; color: inherit; }
.claim-btn {
  flex: 0 0 auto; min-height: 48px; min-width: 88px; padding: 0 16px;
  border-radius: 12px; background: var(--ui-primary); color: var(--color-on-primary);
  font-weight: 700; -webkit-tap-highlight-color: transparent;
}
.claim-btn:disabled { opacity: .6; }
.claim-btn:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }

.metrics-wrap { min-width: 0; container-type: inline-size; }
.metrics {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  min-width: 0; background: var(--sf-surface, var(--color-surface));
  border-radius: 12px; box-shadow: var(--sf-panel-edge); overflow: hidden;
}
.sched-note { margin: 0; padding: 4px 2px 0; color: var(--sf-ink-2, var(--ink-2)); font-size: 13px; font-weight: 500; }
.metric {
  display: grid; gap: 4px; min-width: 0; min-height: 72px;
  padding: 12px 14px; color: inherit; overflow: hidden;
  border-right: 1px solid var(--sf-border, var(--line));
  border-bottom: 1px solid var(--sf-border, var(--line));
}
.metric:nth-child(2) { border-right: 0; }
.metric.reports-card { grid-column: 1 / -1; border-right: 0; border-bottom: 0; }
.my-month-metrics .metric:nth-child(2) { border-right: 0; }
.my-month-metrics .metric { border-bottom: 0; }
.t-n {
  font-size: clamp(16px, 5.2cqi, 20px); line-height: 1.2; font-weight: 700; letter-spacing: -.02em;
  color: var(--sf-ink, var(--ink)); font-variant-numeric: tabular-nums;
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.t-l { font-size: 13px; color: var(--sf-ink-2, var(--ink-2)); font-weight: 600; overflow-wrap: anywhere; }
.reports-title { font-size: 20px; line-height: 1.2; font-weight: 700; color: var(--sf-ink, var(--ink)); }
.reports-hint { font-size: 13px; color: var(--sf-ink-2, var(--ink-2)); font-weight: 600; }
/* 3-up only when this strip itself is wide enough for figures like $12,345.67.
   The 768px Today rail is ~40% of the page, so it stays on the 2+1 stack. */
@container (min-width: 30rem) {
  .metrics { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .metric { border-bottom: 0; }
  .metric:nth-child(2) { border-right: 1px solid var(--sf-border, var(--line)); }
  .metric.reports-card { grid-column: auto; }
}
</style>
