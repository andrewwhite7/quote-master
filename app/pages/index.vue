<script setup lang="ts">
// Today: the daily home (docs/DESIGN-SYSTEM.md §5) and the command center (#136).
// One headline number, round quick actions, then attention cards that only
// appear when something needs a decision. My Day (#148) stays the tech mode:
// own assigned jobs only, matched by user id, Next up with Navigate and Call.
import { money } from '~/utils/helpers'
import { dayKey, jobTotal } from '~/utils/jobs'
import { navigateUrl, nextUpJob, todaysJobsFor } from '~/utils/myDay'
import type { SupabaseClient } from '@supabase/supabase-js'
import { mapOpenJobRows, type OpenJobView } from '~/utils/openJobs'
import { callUrl } from '~/utils/phone'
import { paidInMonth, unpaidTotals } from '~/utils/payments'
import { jobStatus } from '~/utils/status'
import { homeLabel } from '~/utils/homeLabel'
import type { StripeStatus } from '~/utils/stripeConnectStatus'
import { listFollowUps, quoteFollowUpEnabled } from '~/utils/quoteFollowUp'
import { tuneUpEnabled } from '~/utils/tuneUp'
import { attentionCards, invoicesForMoney, payableInvoices, quickActions, todayHero, unscheduledJobs, waitingQuotes } from '~/utils/todayHome'
import { todayEmptyCopy } from '~/utils/emptyState'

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
const nextUp = computed(() => (mineOnly.value ? nextUpJob(todaysJobs.value) : undefined))
// Everything on this list today is finished (not the same as "no jobs").
const allDone = computed(() => mineOnly.value && todaysJobs.value.length > 0 && !nextUp.value)
const restJobs = computed(() => todaysJobs.value.filter((j) => j.id !== nextUp.value?.id))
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
}))

const now = new Date()
const dateLine = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
const greeting = computed(() => {
  const h = now.getHours()
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
  const first = (session.member?.displayName || '').trim().split(/\s+/)[0]
  return first ? `${part}, ${first}` : part
})
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const customerName = (j: { customer?: { name?: string } }) => j.customer?.name || 'No name'
/** Price only when the job actually has a line-item list. A missing list is not $0. */
const rowTotal = (j: { items?: unknown }) => Array.isArray(j.items)
  ? jobTotal({ items: j.items.filter((i) => !!i && typeof i === 'object') })
  : null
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
const claimingId = ref('')
async function loadOpen() {
  if (!showOpen.value || !session.member) {
    openRows.value = []
    return
  }
  const { data, error } = await supabase.rpc('list_open_jobs', { p_org_id: session.member.orgId })
  if (!showOpen.value) return
  if (error) {
    openRows.value = []
    if (!openNote.value) openNote.value = navigator.onLine ? 'Couldn’t load open jobs.' : 'You’re offline. Open jobs need a connection.'
    return
  }
  const rows = Array.isArray(data) ? data as { id?: string, data?: unknown }[] : []
  openRows.value = mapOpenJobRows(rows, today)
}
watch(showOpen, () => { void loadOpen() }, { immediate: true })
async function claimJob(id: string) {
  if (!session.member || claimingId.value) return
  claimingId.value = id
  openNote.value = ''
  try {
    await api<{ job: { assigneeName?: string } }>('/api/jobs/claim', 'POST', { orgId: session.member.orgId, jobId: id })
    const local = state.jobs.find((j) => j.id === id)
    if (local) {
      local.assigneeId = session.member.userId
      local.assigneeName = session.member.displayName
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
  <div class="page today-page" style="padding-top:calc(var(--safe-top) + 16px)">
    <header class="head">
      <div class="head-text">
        <p class="date">{{ dateLine }}</p>
        <h1 class="large-title">{{ pageTitle }}</h1>
        <p class="hello">{{ greeting }}</p>
      </div>
    </header>
    <button type="button" class="search-launch" data-testid="global-search" @click="openSearch">
      <UIcon name="i-lucide-search" class="size-5" />
      <span class="search-ph">{{ can.revenue ? 'Search customers, quotes, jobs, invoices' : 'Search customers, quotes, jobs' }}</span>
      <kbd class="search-kbd">⌘K</kbd>
    </button>
    <SignupAppPrompt />

    <!-- Techs: Next up is the first thing under the title, so it is on screen at 375 without scrolling. -->
    <div v-if="isTech && nextUp" class="next" data-testid="next-up">
      <NuxtLink :to="`/jobs/${nextUp.id}`" class="next-main">
        <span class="next-k">Next up<template v-if="nextUp.status === 'in_progress'"> · In progress</template></span>
        <strong class="next-name">{{ customerName(nextUp) }}</strong>
        <span class="next-when">{{ nextUp.arrivalWindow || 'Any time' }}</span>
        <span v-if="nextUp.serviceAddress" class="next-addr">{{ nextUp.serviceAddress }}</span>
      </NuxtLink>
      <div v-if="navigateUrl(nextUp.serviceAddress) || callUrl(nextUp.customer?.phone || '')" class="next-acts">
        <a v-if="navigateUrl(nextUp.serviceAddress)" :href="navigateUrl(nextUp.serviceAddress)" target="_blank" rel="noopener" class="next-btn"><UIcon name="i-lucide-navigation" class="size-5" />Navigate</a>
        <a v-if="callUrl(nextUp.customer?.phone || '')" :href="callUrl(nextUp.customer?.phone || '')" class="next-btn alt"><UIcon name="i-lucide-phone" class="size-5" />Call</a>
      </div>
    </div>
    <div v-if="isTech && allDone" class="done" data-testid="all-done" role="status">
      <UIcon name="i-lucide-circle-check-big" class="size-6" />
      <span class="grow"><strong>All done for today</strong><span class="done-sub">Nice work. Every job on your list is finished.</span></span>
    </div>

    <section
      class="hero" :class="{ compact: isTech }" data-testid="today-hero" :aria-busy="!confirmed"
      :aria-labelledby="confirmed && hero.showCount ? 'hero-label' : undefined"
      :aria-label="confirmed && hero.showCount ? undefined : (confirmed ? hero.label : 'Checking what’s saved on this device')"
    >
      <template v-if="confirmed">
        <!-- The h1 already names the screen. The empty day shows All clear, not the title again. -->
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

    <GettingStarted v-if="!isTech && confirmed" />

    <nav class="quick" data-testid="quick-actions" aria-label="Quick actions">
      <NuxtLink v-for="a in actions" :key="a.id" :to="a.to" class="qact" :data-testid="`quick-${a.id}`">
        <span class="qball"><UIcon :name="a.icon" class="size-6" /></span>
        <span class="qlabel">{{ a.label }}</span>
      </NuxtLink>
    </nav>

    <section v-if="cards.length" class="cards" data-testid="attention-cards" aria-label="Needs attention">
      <article v-for="(c, i) in cards" :key="c.id" class="acard" :data-testid="`attention-${c.id}`">
        <span class="acard-copy">
          <strong>{{ c.title }}</strong>
          <span class="acard-d">{{ c.detail }}</span>
        </span>
        <NuxtLink :to="c.to" class="acard-btn" :class="{ alt: i > 0 }">{{ c.action }}</NuxtLink>
      </article>
    </section>

    <section aria-labelledby="sched-h">
      <div class="sec-head">
        <h2 id="sched-h">Schedule <span class="count">{{ todaysJobs.length }}</span></h2>
        <NuxtLink to="/jobs" class="sec-link">All jobs ›</NuxtLink>
      </div>
      <div v-if="!isTech" class="seg" role="group" aria-label="Which jobs">
        <button type="button" :aria-pressed="!showMine" :class="{ on: !showMine }" @click="showMine = false">Everyone</button>
        <button type="button" :aria-pressed="showMine" :class="{ on: showMine }" @click="showMine = true">Mine</button>
      </div>
      <div v-if="!isTech && nextUp" class="next" data-testid="next-up">
        <NuxtLink :to="`/jobs/${nextUp.id}`" class="next-main">
          <span class="next-k">Next up<template v-if="nextUp.status === 'in_progress'"> · In progress</template></span>
          <strong class="next-name">{{ customerName(nextUp) }}</strong>
          <span class="next-when">{{ nextUp.arrivalWindow || 'Any time' }}</span>
          <span v-if="nextUp.serviceAddress" class="next-addr">{{ nextUp.serviceAddress }}</span>
        </NuxtLink>
        <div v-if="navigateUrl(nextUp.serviceAddress) || callUrl(nextUp.customer?.phone || '')" class="next-acts">
          <a v-if="navigateUrl(nextUp.serviceAddress)" :href="navigateUrl(nextUp.serviceAddress)" target="_blank" rel="noopener" class="next-btn"><UIcon name="i-lucide-navigation" class="size-5" />Navigate</a>
          <a v-if="callUrl(nextUp.customer?.phone || '')" :href="callUrl(nextUp.customer?.phone || '')" class="next-btn alt"><UIcon name="i-lucide-phone" class="size-5" />Call</a>
        </div>
      </div>
      <div v-if="!isTech && allDone" class="done" data-testid="all-done" role="status">
        <UIcon name="i-lucide-circle-check-big" class="size-6" />
        <span class="grow"><strong>All done for today</strong><span class="done-sub">Nice work. Every job on your list is finished.</span></span>
      </div>
      <div data-testid="todays-jobs">
        <div v-if="todaysJobs.length" class="list">
          <NuxtLink v-for="j in (nextUp ? restJobs : todaysJobs)" :key="j.id" :to="`/jobs/${j.id}`" class="list-row tjob">
            <JobTime :window="j.arrivalWindow" />
            <span class="grow">
              <strong class="ellipsis" style="display:block">{{ customerName(j) }}</strong>
              <span class="sub" style="display:block">{{ [j.serviceAddress, j.assigneeName || 'Unassigned'].filter(Boolean).join(' · ') }}</span>
            </span>
            <span class="trail">
              <span v-if="can.revenue && rowTotal(j) != null" class="tabular amt">{{ money(rowTotal(j) ?? 0) }}</span>
              <StatusBadge v-if="badgeFor(j)" :status="badgeFor(j)!" />
            </span>
          </NuxtLink>
        </div>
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

    <section v-if="showOpen" aria-labelledby="open-h" data-testid="open-jobs">
      <div class="sec-head">
        <h2 id="open-h">Open jobs <span class="count">{{ openRows.length }}</span></h2>
      </div>
      <p v-if="openNote" class="open-note" role="alert">{{ openNote }}</p>
      <div class="list">
        <div v-for="j in openRows" :key="j.id" class="list-row open-row" :data-testid="`open-job-${j.id}`">
          <NuxtLink :to="`/jobs/${j.id}`" class="grow open-link">
            <strong class="ellipsis" style="display:block">{{ j.customerName }}</strong>
            <span class="sub" style="display:block">{{ j.when }}</span>
            <span v-if="j.serviceAddress" class="sub" style="display:block">{{ j.serviceAddress }}</span>
            <span v-if="j.description" class="sub" style="display:block">{{ j.description }}</span>
          </NuxtLink>
          <button type="button" class="claim-btn" :disabled="!!claimingId" :aria-label="`Claim job for ${j.customerName}`" @click="claimJob(j.id)">
            {{ claimingId === j.id ? 'Claiming…' : 'Claim' }}
          </button>
        </div>
        <div v-if="!openRows.length" class="list-row none" data-testid="no-open-jobs">
          <UIcon name="i-lucide-inbox" class="size-5" />
          <span class="grow">No open jobs right now</span>
        </div>
      </div>
    </section>

    <section v-if="can.revenue" aria-labelledby="money-h">
      <div class="sec-head">
        <h2 id="money-h">This month</h2>
        <NuxtLink to="/quotes" class="sec-link">All quotes ›</NuxtLink>
      </div>
      <div class="tiles">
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
        <NuxtLink to="/reports" class="reports-card" data-testid="reports-card">
          <span class="reports-ico"><UIcon name="i-lucide-chart-column" class="size-5" /></span>
          <span class="reports-title">Reports</span>
          <span class="reports-hint">Close rate, ticket, mix</span>
        </NuxtLink>
      </div>
    </section>
    <NuxtLink v-else to="/quotes" class="sec-link solo">All quotes ›</NuxtLink>
  </div>
</template>

<style scoped>
.today-page { min-width: 0; }
.head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 14px; margin-bottom: 8px; }
.head-text { min-width: 0; }
.date { margin: 8px 4px 0; font-size: var(--text-md); font-weight: 600; color: var(--ink-3); }
.head .large-title { margin: 0 4px; }
.hello { margin: 2px 4px 0; color: var(--ink-2); font-weight: 500; }
.search-launch {
  display: flex; align-items: center; gap: 10px; width: 100%;
  min-height: 48px; margin: 12px 0 14px; padding: 0 14px;
  border: 1px solid var(--line); border-radius: 12px;
  background: var(--color-surface); color: var(--ink-3);
  font: inherit; font-size: 16px; font-weight: 500; text-align: left;
}
.search-launch:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.search-ph { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.search-kbd {
  flex: 0 0 auto; display: none; padding: 2px 7px; border-radius: 6px;
  border: 1px solid var(--line); background: var(--bg);
  font: inherit; font-size: 12px; font-weight: 700; color: var(--ink-3);
}
@media (min-width: 768px) { .search-kbd { display: inline; } }

.hero { margin: 4px 4px 16px; }
.hero-k { margin: 0; font-size: var(--text-md); font-weight: 600; color: var(--ink-3); }
/* 56px / 700 is the hero step in DESIGN-SYSTEM 4.3. Three tabular digits fit in the 375px page. */
.hero-n {
  margin: 2px 0 0; font-size: 56px; line-height: 1; font-weight: 700;
  letter-spacing: -.03em; color: var(--ink); max-width: 100%;
}
.hero-word { font-size: 40px; letter-spacing: -.03em; }
.hero.compact .hero-n { font-size: 34px; }
.hero-d { margin: 6px 0 0; color: var(--ink-2); font-weight: 500; }
.hero-skel {
  display: block; width: 88px; height: 56px; margin-top: 6px; border-radius: var(--qm-radius-md);
  background: var(--navy-soft);
}
.hero.compact .hero-skel { width: 72px; height: 34px; }
@media (prefers-reduced-motion: no-preference) {
  .hero-skel { animation: hero-pulse 1.2s ease-in-out infinite; }
}
@keyframes hero-pulse { 50% { opacity: .45; } }

.quick { display: flex; flex-wrap: wrap; gap: 8px 10px; margin: 0 0 18px; min-width: 0; max-width: 100%; }
.qact {
  flex: 1 1 72px; max-width: 96px; min-width: min(72px, 100%); min-height: 48px;
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  color: var(--ink-2); font-size: 14px; font-weight: 600; line-height: 1.2; text-align: center;
  -webkit-tap-highlight-color: transparent;
}
.qball {
  width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center;
  background: var(--navy-soft); color: var(--ui-primary);
  transition: filter .12s, transform .12s;
}
.qlabel { display: block; max-width: 100%; overflow-wrap: anywhere; }
.qact:active .qball { filter: brightness(.88); transform: scale(.97); }
.qact:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; border-radius: 12px; }
@media (hover: hover) { .qact:hover .qball { filter: brightness(.94); } }
@media (prefers-reduced-motion: reduce) {
  .qball, .acard-btn { transition: none; }
  .qact:active .qball, .acard-btn:active { transform: none; }
}

/* The row layout follows the card's own width, not the window. A 1024px
   iPad with the sidebar open only has ~750px of page, and a viewport
   min-width of 768px was putting the button beside a sentence that then
   spilled past the screen. */
.cards { display: grid; gap: 10px; margin-bottom: 18px; min-width: 0; max-width: 100%; container-type: inline-size; }
.acard {
  display: flex; flex-flow: column nowrap; align-items: stretch; gap: 12px;
  min-width: 0; max-width: 100%;
  padding: 14px 16px; border-radius: var(--qm-radius-lg);
  background: var(--color-surface); border: 1px solid var(--line);
}
/* Basis is auto while stacked. 12rem is a width, and on a column it becomes a min-height. */
.acard-copy { display: grid; gap: 2px; min-width: 0; flex: 0 1 auto; }
.acard-copy strong, .acard-d { min-width: 0; overflow-wrap: anywhere; }
.acard-copy strong { font-size: var(--qm-text-lg); }
.acard-d { color: var(--ink-2); font-size: var(--qm-text-sm); font-weight: 500; }
.acard-btn {
  min-height: 48px; min-width: 48px; padding: 0 18px; border-radius: var(--qm-radius-md);
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--ui-primary); color: var(--ui-bg); font-weight: 700;
  transition: filter .12s, transform .12s; -webkit-tap-highlight-color: transparent;
}
.acard-btn.alt { background: var(--navy-soft); color: var(--ui-primary); }
.acard-btn:active { filter: brightness(.82); transform: scale(.97); }
.acard-btn.alt:active { filter: brightness(.9); }
.acard-btn:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
@container (min-width: 40rem) {
  .acard { flex-direction: row; flex-wrap: wrap; align-items: center; }
  .acard-copy { flex: 1 1 12rem; }
  .acard-btn { flex: 0 1 auto; min-width: 140px; max-width: 100%; }
}

section { display: flex; flex-direction: column; align-items: stretch; min-width: 0; margin-bottom: 22px; }
.sec-head {
  display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 12px;
  width: 100%; min-width: 0; min-height: 48px; margin: 0 0 8px;
}
.sec-head h2 { min-width: 0; margin: 0; font-size: var(--qm-text-xl); font-weight: 700; display: flex; align-items: center; gap: 8px; }
.count { background: var(--navy-soft); color: var(--ui-primary); border-radius: var(--radius-full); padding: 1px 9px; font-size: var(--qm-text-sm); font-weight: 700; }
.sec-link { flex: 0 0 auto; white-space: nowrap; color: var(--blue); font-weight: 600; font-size: var(--text-body); min-height: 48px; display: inline-flex; align-items: center; }
.sec-link.solo { margin: 0 4px; }

.seg {
  display: flex; flex-flow: row nowrap; align-items: stretch; width: 100%; min-width: 0; box-sizing: border-box;
  gap: 4px; padding: 3px; margin-bottom: 10px; border-radius: var(--qm-radius-lg); background: var(--navy-soft);
}
.seg button { flex: 1 1 0; min-width: 0; height: 48px; min-height: 48px; margin: 0; border-radius: var(--qm-radius-lg); font-weight: 600; color: var(--ink-2); }
.seg button.on { background: var(--color-surface); color: var(--ink); box-shadow: 0 1px 2px rgb(0 0 0 / .12); }
.next { margin-bottom: 12px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 2px solid var(--ui-primary); overflow: hidden; }
.next-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; padding: 14px 16px 10px; }
.next-k { font-size: var(--qm-text-sm); font-weight: 700; color: var(--ui-primary); text-transform: uppercase; letter-spacing: .04em; }
.next-name, .next-addr, .next-when { overflow-wrap: anywhere; }
.next-name { font-size: var(--qm-text-xl); font-weight: 800; }
.next-when { font-weight: 600; color: var(--ink-2); }
.next-addr { color: var(--ink-3); }
.next-acts { display: flex; gap: 10px; padding: 0 16px 14px; }
.next-btn { flex: 1; min-width: 0; min-height: 48px; display: inline-flex; align-items: center; justify-content: center; gap: 8px; border-radius: var(--qm-radius-md); font-weight: 700; text-align: center; background: var(--ui-primary); color: var(--ui-bg); transition: filter .12s, transform .12s; -webkit-tap-highlight-color: transparent; }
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
.none { flex-wrap: nowrap; align-items: center; width: 100%; gap: 10px; color: var(--ink-3); }
.none .grow { flex: 1; min-width: 0; }
.none-link { flex: 0 0 auto; color: var(--blue); font-weight: 600; font-size: var(--qm-text-sm); white-space: nowrap; min-height: 48px; display: inline-flex; align-items: center; }
.open-note { margin: 0 0 8px; color: var(--ink-2); font-weight: 600; }
.open-link { display: grid; align-content: center; min-height: 44px; color: inherit; }
.claim-btn {
  flex: 0 0 auto; min-height: 48px; min-width: 88px; padding: 0 16px;
  border-radius: var(--qm-radius-md); background: var(--ui-primary); color: var(--ui-bg);
  font-weight: 700; -webkit-tap-highlight-color: transparent;
}
.claim-btn:disabled { opacity: .6; }
.claim-btn:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.claim-btn:active:not(:disabled) { filter: brightness(.82); }

.tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; min-width: 0; }
.list { min-width: 0; max-width: 100%; }
@media (max-width: 560px) { .tiles { grid-template-columns: 1fr; } }
.tile {
  display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto; column-gap: 12px; align-items: center;
  padding: 12px 14px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 1px solid var(--line); min-width: 0;
}
.tile .t-ico { grid-row: 1 / 3; margin: 0; }
.tile .t-n, .tile .t-l { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tile:active { background: var(--bg); }
.reports-card {
  display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto; column-gap: 12px; align-items: center;
  min-height: 44px; padding: 12px 14px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 1px solid var(--line); min-width: 0;
}
.reports-card:active { background: var(--bg); }
.reports-ico { grid-row: 1 / 3; width: 38px; height: 38px; margin: 0; border-radius: 10px; display: grid; place-items: center; background: var(--info-soft); color: var(--info); }
.reports-title, .reports-hint { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.reports-title { font-size: var(--qm-text-xl); line-height: 1.2; font-weight: 800; letter-spacing: -.02em; color: var(--ink); }
.reports-hint { font-size: var(--qm-text-sm); color: var(--ink-3); font-weight: 600; }
.t-ico { width: 38px; height: 38px; border-radius: 10px; display: grid; place-items: center; }
.t-ico.good { background: var(--green-soft); color: var(--green); }
.t-ico.warn { background: var(--gold-soft); color: var(--gold-ink); }
.t-n { font-size: var(--qm-text-xl); line-height: 1.2; font-weight: 800; letter-spacing: -.02em; color: var(--ink); }
.t-l { font-size: var(--qm-text-sm); color: var(--ink-3); font-weight: 600; }
</style>
