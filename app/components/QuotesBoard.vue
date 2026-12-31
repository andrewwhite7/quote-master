<script setup lang="ts">
import type { Quote, QuoteOption, QuoteStatus } from '~/utils/types'
import { listedOptions, money, optionTotal, quoteDate } from '~/utils/helpers'
import { showsExpiredBadge } from '~/utils/expiry'
import { QUOTE_STATUS } from '~/utils/status'
import { rowIsSelected, splitSelectedId } from '~/utils/splitView'
import { emptyListCopy, filteredEmptyCopy, listEmptyKind } from '~/utils/emptyState'
import { bindFocusRefresh } from '~/utils/focusRefresh'

const { state, newQuote, deleteQuote, sync } = useStore()
const { can } = useSession()
const { templatesForTrade } = useTrade()
const shownTemplates = computed(() => templatesForTrade(state.templates))
const route = useRoute()
const router = useRouter()
const { show } = useAppToast()
const { search, filter, editing } = useQuotesBoardState()
const pendingDelete = ref<Quote | null>(null)
const selectedId = computed(() => splitSelectedId(route.path))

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
  if (selectedId.value === q.id) router.replace('/quotes')
}

const FILTERS = ['all', 'draft', 'sent', 'approved', 'declined'] as const
const followMode = computed(() => route.query.followUp === 'needs')
// "Waiting on customer" on Today opens this list filtered to Sent.
if (route.path === '/quotes') filter.value = FILTERS.includes(route.query.status as never) ? route.query.status as QuoteStatus : 'all'
watch(() => route.query.status, (status) => {
  if (route.path !== '/quotes') return
  filter.value = FILTERS.includes(status as never) ? status as QuoteStatus : 'all'
})
// The address follows the filter, so Back and reload keep what you picked.
watch(filter, (f) => {
  if (route.path !== '/quotes') return
  router.replace({ query: { ...route.query, status: f === 'all' ? undefined : f } })
})
const choosing = ref(route.query.new === '1')
if (route.query.new) router.replace({ query: { ...route.query, new: undefined } })

const quotes = computed(() => {
  const s = search.value.trim().toLowerCase()
  return state.quotes.filter((q) =>
    (filter.value === 'all' || q.status === filter.value)
    && (!s || [q.customer.name, q.customer.address, q.title, String(q.number)].some((x) => x.toLowerCase().includes(s))))
})

/** Priced options only. A missing list, a null entry, or an option with no items contributes nothing. */
function pricedOptions(options: unknown) {
  return listedOptions<QuoteOption>(options).filter((o) => Array.isArray(o.items))
}
function range(q: Quote) {
  if (q.approval) return money(q.approval.total)
  const t = pricedOptions(q.options).map(optionTotal)
  if (!t.length) return '-'
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
/** Template row in the new-quote sheet. Counts every real option; the "from" price skips ones with no items. */
function templateChoice(options: unknown) {
  const n = listedOptions<QuoteOption>(options).length
  const priced = pricedOptions(options)
  const from = priced.length ? ` · from ${money(Math.min(...priced.map(optionTotal)))}` : ''
  return `${n} option${n === 1 ? '' : 's'}${from}`
}
// Sent or draft past its valid-until date shows as Expired (same rule as the editor).
const badge = (q: Quote) => showsExpiredBadge(q, state.settings.validDays)
  ? QUOTE_STATUS.expired : QUOTE_STATUS[q.status]
const counts = computed(() => {
  const c: Record<string, number> = { all: state.quotes.length }
  for (const q of state.quotes) c[q.status] = (c[q.status] ?? 0) + 1
  return c
})
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'
const quotesKind = computed(() => listEmptyKind({
  total: state.quotes.length,
  visible: quotes.value.length,
  query: search.value,
  filtered: filter.value !== 'all',
}))
const quotesEmpty = computed(() => emptyListCopy('quotes', can))
const quotesFiltered = computed(() => filteredEmptyCopy({
  query: search.value,
  noun: 'quotes',
  hasFilters: filter.value !== 'all',
}))
function resetQuoteFilters() {
  search.value = ''
  filter.value = 'all'
}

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

// Customer approval lands on the server while this list is open. Pull on
// return-to-tab / window focus so Sent becomes Approved without a full reload.
let stopFocusRefresh: (() => void) | undefined
onMounted(() => {
  stopFocusRefresh = bindFocusRefresh(() => { void sync.run() }, {
    shouldSkip: () => editing.value || choosing.value || !!pendingDelete.value,
  })
})
onBeforeUnmount(() => { stopFocusRefresh?.() })
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <div class="row">
        <h1 class="large-title" style="flex:1">Quotes</h1>
        <UButton size="xl" icon="i-lucide-plus" class="new min-h-[44px]" @click="choosing = true">New quote</UButton>
      </div>

      <QuoteFollowUp v-if="followMode" />
      <UInput v-else v-model="search" type="search" size="xl" icon="i-lucide-search" placeholder="Search name, address or quote #" class="w-full" />
      <div v-if="!followMode" class="pills" style="margin:12px 0 14px" role="group" aria-label="Show">
        <button v-for="f in FILTERS" :key="f" :class="{ on: filter === f }" :aria-pressed="filter === f" @click="filter = f">
          <span class="f-label">{{ f }}</span><span class="f-n tabular">{{ counts[f] ?? 0 }}</span>
        </button>
      </div>

      <EmptyState v-if="!followMode && quotesKind === 'empty'" :icon="quotesEmpty.icon" :title="quotesEmpty.title">
        {{ quotesEmpty.body }}
        <template v-if="quotesEmpty.action" #action>
          <UButton size="xl" icon="i-lucide-plus" @click="choosing = true">{{ quotesEmpty.action.label }}</UButton>
        </template>
      </EmptyState>
      <EmptyState v-else-if="!followMode && quotesKind === 'filtered'" :icon="quotesFiltered.icon" :title="quotesFiltered.title">
        {{ quotesFiltered.body }}
        <template #action>
          <UButton size="xl" color="neutral" variant="outline" @click="resetQuoteFilters">{{ quotesFiltered.actionLabel }}</UButton>
        </template>
      </EmptyState>

      <template v-else-if="!followMode">
        <div class="row list-head">
          <span class="muted" style="font-size:13px">{{ editing ? 'Tap − to delete' : 'Swipe left on a quote to delete' }}</span>
          <span class="spacer" />
          <button class="btn ghost sm" @click="editing = !editing">{{ editing ? 'Done' : 'Edit' }}</button>
        </div>
        <div class="list quote-list">
          <div v-for="q in quotes" :key="q.id" class="qline" :class="{ editing }">
            <button v-if="editing" class="minus" :aria-label="`Delete quote ${q.number}`" @click="remove(q)">−</button>
            <SwipeRow :to="`/q/${q.id}`" :selected="rowIsSelected(q.id, selectedId)" style="flex:1;min-width:0" @action="remove(q)">
              <span class="avatar" :class="q.status">{{ initials(q.customer.name) }}</span>
              <span class="grow">
                <strong class="ellipsis q-name">{{ q.customer.name || 'No name yet' }}</strong>
                <div class="sub">#{{ q.number }} · {{ q.title }} · {{ quoteDate(q) }}</div>
              </span>
              <span class="q-trail">
                <div v-if="can.revenue" class="tabular q-total">{{ range(q) }}</div>
                <UBadge v-if="q.status === 'sent' && state.activity[q.id]?.views" color="info" variant="subtle" size="md" icon="i-lucide-eye" class="mt-1 whitespace-nowrap">Viewed {{ state.activity[q.id]!.views }}×</UBadge>
                <StatusBadge v-else :status="badge(q)" class="mt-1" />
              </span>
            </SwipeRow>
          </div>
        </div>
      </template>

      <NuxtLink to="/deleted" class="btn ghost block" style="margin-top:14px"><UIcon name="i-lucide-trash-2" class="size-5" /> Recently deleted</NuxtLink>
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
          <button v-for="t in shownTemplates" :key="t.id" class="tpl" :class="{ picked: picked === t.id }" :aria-pressed="picked === t.id" @click="picked = t.id">
            <span class="tpl-cat">{{ t.category }}</span>
            <strong>{{ t.name }}</strong>
            <span class="muted">{{ templateChoice(t.options) }}</span>
          </button>
          <button class="tpl blank" :class="{ picked: picked === null }" :aria-pressed="picked === null" @click="picked = null">
            <span class="tpl-cat">Blank</span>
            <strong>Start from scratch</strong>
            <span class="muted">Build options from your pricebook</span>
          </button>
        </div>
        <div v-if="picked !== undefined" class="pick-foot">
          <span class="muted grow">{{ picked === null ? 'Blank quote' : shownTemplates.find((t) => t.id === picked)?.name }}</span>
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
.new { flex: 0 0 auto; }
.f-n { margin-left: 6px; font-size: var(--qm-text-xs); opacity: .75; font-variant-numeric: tabular-nums; }
.list-head { margin: -4px 2px 6px; }
.quote-list { margin-top: 0; }
.qline { display: flex; align-items: stretch; min-width: 0; background: var(--sf-surface, var(--color-surface)); border-bottom: 1px solid var(--sf-border, var(--line-2)); }
.qline:last-child { border-bottom: 0; }
.minus { flex: 0 0 52px; min-width: 44px; min-height: 44px; border: 0; background: var(--sf-surface, var(--color-surface)); display: grid; place-items: center; padding: 0; font-size: 0; touch-action: manipulation; }
.minus::before { content: "−"; width: 26px; height: 26px; border-radius: 50%; background: var(--red); color: var(--color-on-error); font-size: var(--qm-text-2xl); font-weight: 700; line-height: 25px; text-align: center; }
.avatar { flex: 0 0 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: var(--text-body); background: var(--navy-soft); color: var(--navy); }
.q-name { display: block; min-width: 0; color: var(--sf-ink, var(--ink)); }
.q-trail { flex: 0 0 auto; text-align: right; max-width: 42%; min-width: 0; }
.q-total { font-weight: 700; font-size: 15px; white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--sf-ink, var(--ink)); }
.avatar.approved { background: var(--green-soft); color: var(--green); }
.avatar.sent { background: var(--info-soft); color: var(--info); }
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
