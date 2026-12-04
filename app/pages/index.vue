<script setup lang="ts">
import type { Quote, QuoteStatus } from '~/utils/types'
import { money, optionTotal, quoteDate } from '~/utils/helpers'
import { byWindow, dayKey, dayLabel, JOB_STATUS_LABEL, jobTotal } from '~/utils/jobs'
import { paidInMonth, unpaidTotals } from '~/utils/payments'

const { state, newQuote, deleteQuote } = useStore()
const { can } = useSession()
const router = useRouter()
const { show } = useAppToast()
const editing = ref(false)
const pendingDelete = ref<Quote | null>(null)

function remove(q: Quote) {
  pendingDelete.value = q
}
function confirmRemove() {
  const q = pendingDelete.value
  if (!q) return
  pendingDelete.value = null
  const undo = deleteQuote(q.id)
  show(`Quote #${q.number} deleted`, { label: 'Undo', run: undo })
  if (!state.quotes.length) editing.value = false
}

const search = ref('')
const filter = ref<QuoteStatus | 'all'>('all')
const choosing = ref(false)

const quotes = computed(() => {
  const s = search.value.trim().toLowerCase()
  return state.quotes.filter((q) =>
    (filter.value === 'all' || q.status === filter.value)
    && (!s || [q.customer.name, q.customer.address, q.title, String(q.number)].some((x) => x.toLowerCase().includes(s))))
})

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

function range(q: Quote) {
  if (q.approval) return money(q.approval.total)
  const t = q.options.map(optionTotal)
  if (!t.length) return '-'
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'

// Nothing is created until "Create quote": tapping a template and then
// changing your mind (Back / Cancel / swipe the sheet away) leaves no draft.
const picked = ref<string | null | undefined>(undefined)
function startPicked() {
  if (picked.value === undefined) return
  const q = newQuote(picked.value ?? undefined)
  choosing.value = false
  picked.value = undefined
  router.push(`/q/${q.id}`)
}
watch(choosing, (open) => { if (!open) picked.value = undefined })
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <section class="today" aria-labelledby="today-h">
        <div class="row">
          <h1 id="today-h" class="large-title" style="flex:1;margin-bottom:2px">Today</h1>
          <NuxtLink to="/jobs/new" class="btn new-job">+ New job</NuxtLink>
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
        <button class="stat" @click="filter = 'sent'">
          <span class="stat-n">{{ stats.openCount }}</span>
          <span class="stat-l">Waiting on customer</span>
        </button>
        <NuxtLink to="/jobs" class="stat">
          <span class="stat-n green tabular" data-testid="paid-this-month">{{ money(stats.paid.total) }}</span>
          <span class="stat-l">Paid this month ({{ stats.paid.count }})</span>
        </NuxtLink>
        <NuxtLink to="/jobs" class="stat">
          <span class="stat-n gold tabular">{{ money(stats.unpaid.total) }}</span>
          <span class="stat-l">Still owed ({{ stats.unpaid.count }})</span>
        </NuxtLink>
      </div>

      <div class="row">
        <h2 class="quotes-h" style="flex:1">Quotes</h2>
        <button class="btn primary new" @click="choosing = true">+ New quote</button>
      </div>

      <input v-model="search" class="input" type="search" placeholder="Search name, address or quote #">
      <div class="pills" style="margin:12px 0 14px">
        <button v-for="f in ['all', 'draft', 'sent', 'approved', 'declined'] as const" :key="f" :class="{ on: filter === f }" @click="filter = f">{{ f }}</button>
      </div>

      <div v-if="!state.quotes.length" class="card empty">
        <div class="hero-ico">＋</div>
        <h2>Write your first quote</h2>
        <p class="muted" style="margin:0 0 18px">Pick a template and your good / better / best options load in one tap.</p>
        <button class="btn primary" @click="choosing = true">New quote</button>
      </div>
      <div v-else-if="!quotes.length" class="muted" style="text-align:center;padding:30px">No quotes match.</div>

      <template v-else>
        <div class="row list-head">
          <span class="muted" style="font-size:13px">{{ editing ? 'Tap − to delete' : 'Swipe left on a quote to delete' }}</span>
          <span class="spacer" />
          <button class="btn ghost sm" @click="editing = !editing">{{ editing ? 'Done' : 'Edit' }}</button>
        </div>
        <div class="list">
          <div v-for="q in quotes" :key="q.id" class="qline" :class="{ editing }">
            <button v-if="editing" class="minus" :aria-label="`Delete quote ${q.number}`" @click="remove(q)">−</button>
            <SwipeRow :to="`/q/${q.id}`" style="flex:1;min-width:0" @action="remove(q)">
              <span class="avatar" :class="q.status">{{ initials(q.customer.name) }}</span>
              <span class="grow">
                <strong class="ellipsis" style="display:block">{{ q.customer.name || 'No name yet' }}</strong>
                <div class="sub">#{{ q.number }} · {{ q.title }} · {{ quoteDate(q) }}</div>
              </span>
              <span style="text-align:right">
                <div v-if="can.revenue" class="tabular" style="font-weight:700;font-size:15px;white-space:nowrap">{{ range(q) }}</div>
                <span v-if="q.status === 'sent' && state.activity[q.id]?.views" class="chip sent" style="margin-top:4px">👁 Viewed {{ state.activity[q.id]!.views }}×</span>
                <span v-else class="chip" :class="q.status" style="margin-top:4px">{{ q.status }}</span>
              </span>
            </SwipeRow>
          </div>
        </div>
      </template>

      <NuxtLink to="/deleted" class="btn ghost block" style="margin-top:14px">Recently deleted</NuxtLink>
    </div>

    <div v-if="pendingDelete" class="sheet-backdrop" @click.self="pendingDelete = null">
      <div class="sheet" role="alertdialog" aria-labelledby="delete-quote-list-h">
        <div class="grab" />
        <h2 id="delete-quote-list-h">Delete quote #{{ pendingDelete.number }}?</h2>
        <p>The quote will move to Recently deleted. Signed agreements and completed work are not affected.</p>
        <button class="btn danger block" style="min-height:54px" @click="confirmRemove">Delete quote</button>
        <button class="btn block" style="margin-top:8px" @click="pendingDelete = null">Keep quote</button>
      </div>
    </div>

    <div v-if="choosing" class="sheet-backdrop" @click.self="choosing = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>New quote</h2><button class="btn ghost sm" @click="choosing = false">Cancel</button></div>
        <div class="tpls">
          <button v-for="t in state.templates" :key="t.id" class="tpl" :class="{ picked: picked === t.id }" :aria-pressed="picked === t.id" @click="picked = t.id">
            <span class="tpl-cat">{{ t.category }}</span>
            <strong>{{ t.name }}</strong>
            <span class="muted">{{ t.options.length }} option{{ t.options.length === 1 ? '' : 's' }}<template v-if="t.options.length"> · from {{ money(Math.min(...t.options.map(optionTotal))) }}</template></span>
          </button>
          <button class="tpl blank" :class="{ picked: picked === null }" :aria-pressed="picked === null" @click="picked = null">
            <span class="tpl-cat">Blank</span>
            <strong>Start from scratch</strong>
            <span class="muted">Build options from your pricebook</span>
          </button>
        </div>
        <div v-if="picked !== undefined" class="pick-foot">
          <span class="muted grow">{{ picked === null ? 'Blank quote' : state.templates.find((t) => t.id === picked)?.name }}</span>
          <button class="btn" @click="choosing = false">Cancel</button>
          <button class="btn primary" @click="startPicked">Create quote</button>
        </div>
        <p v-else class="muted" style="margin:12px 4px 0;font-size:14px">Pick a template, then Create quote. Nothing is saved until then.</p>
        <NuxtLink v-if="can.manage" to="/pricebook?tab=templates" class="btn ghost block" style="margin-top:8px">Manage templates</NuxtLink>
      </div>
    </div>
  </div>
</template>

<style scoped>
.new { border-radius: var(--qm-radius-xl); }
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 18px 0 14px; }
@media (max-width: 560px) { .stats { grid-template-columns: 1fr 1fr; } .stats > :first-child { grid-column: 1 / -1; } }
.stat-n.gold { color: var(--gold-ink); }
.today-date { margin: 0 4px 10px; font-weight: 600; }
.unscheduled-alert { margin: var(--space-4) 0; text-decoration: none; }
.alert-sub { font-size: var(--qm-text-sm); font-weight: 500; }
.new-job { border-radius: var(--qm-radius-xl); }
.tjob .when { flex: 0 0 auto; min-width: 84px; white-space: nowrap; font-weight: 700; font-size: var(--qm-text-sm); color: var(--color-primary); }
.quotes-h { font-size: var(--qm-text-2xl); font-weight: 800; letter-spacing: -.02em; margin: 6px 4px 10px; }
.stat { display: grid; gap: 2px; text-align: left; background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius); padding: 14px 16px; }
.stat-n { font-size: var(--qm-text-2xl); font-weight: 800; letter-spacing: -.02em; color: var(--navy); }
.stat-n.green { color: var(--green); }
.stat-l { font-size: var(--qm-text-sm); color: var(--ink-3); font-weight: 600; }
.list-head { margin: -4px 2px 6px; }
.qline { display: flex; align-items: stretch; background: var(--color-surface); border-bottom: 1px solid var(--line-2); }
.qline:last-child { border-bottom: 0; }
.minus { flex: 0 0 52px; border: 0; background: var(--color-surface); display: grid; place-items: center; padding: 0; font-size: 0; }
.minus::before { content: "−"; width: 26px; height: 26px; border-radius: 50%; background: var(--red); color: var(--color-on-primary); font-size: var(--qm-text-2xl); font-weight: 700; line-height: 25px; text-align: center; }
.avatar { flex: 0 0 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: var(--text-body); background: var(--navy-soft); color: var(--navy); }
.avatar.approved { background: var(--green-soft); color: var(--green); }
.avatar.sent { background: var(--blue-soft); color: var(--blue); }
.avatar.declined { background: var(--red-soft); color: var(--red); }
.hero-ico { width: 56px; height: 56px; border-radius: var(--qm-radius-lg); background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-size: var(--qm-text-3xl); margin: 0 auto 14px; }
.tpls { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; }
.tpl { display: grid; gap: 4px; text-align: left; padding: 16px; border-radius: var(--qm-radius-lg); border: 1px solid var(--line); background: var(--color-surface); min-height: 110px; align-content: start; }
.tpl:active { border-color: var(--blue); background: var(--blue-soft); }
.tpl strong { font-size: var(--qm-text-lg); }
.tpl .muted { font-size: var(--qm-text-sm); }
.tpl-cat { font-size: var(--qm-text-xs); font-weight: 800; letter-spacing: .09em; text-transform: uppercase; color: var(--blue); }
.tpl.blank { border-style: dashed; background: var(--bg); }
.tpl.picked { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue-soft); }
.pick-foot { display: flex; align-items: center; gap: 10px; margin-top: 14px; }
.pick-foot .grow { flex: 1; min-width: 0; font-weight: 600; }
</style>
