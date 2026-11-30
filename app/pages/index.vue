<script setup lang="ts">
import type { Quote, QuoteStatus } from '~/utils/types'
import { money, optionTotal, quoteDate } from '~/utils/helpers'

const { state, newQuote } = useStore()
const router = useRouter()

const search = ref('')
const filter = ref<QuoteStatus | 'all'>('all')
const choosing = ref(false)

const quotes = computed(() => {
  const s = search.value.trim().toLowerCase()
  return state.quotes.filter((q) =>
    (filter.value === 'all' || q.status === filter.value)
    && (!s || [q.customer.name, q.customer.address, q.title, String(q.number)].some((x) => x.toLowerCase().includes(s))))
})

const stats = computed(() => {
  const month = new Date().toISOString().slice(0, 7)
  const sent = state.quotes.filter((q) => q.status === 'sent')
  const won = state.quotes.filter((q) => q.status === 'approved' && q.approval?.at.startsWith(month))
  return {
    openCount: sent.length,
    wonCount: won.length,
    wonTotal: won.reduce((s, q) => s + (q.approval?.total ?? 0), 0),
  }
})

function range(q: Quote) {
  if (q.approval) return money(q.approval.total)
  const t = q.options.map(optionTotal)
  if (!t.length) return '-'
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'

function start(templateId?: string) {
  const q = newQuote(templateId)
  router.push(`/q/${q.id}`)
}
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <div class="row">
        <h1 class="large-title" style="flex:1">Quotes</h1>
        <button class="btn primary new" @click="choosing = true">+ New quote</button>
      </div>

      <div v-if="state.quotes.length" class="stats">
        <button class="stat" @click="filter = 'sent'">
          <span class="stat-n">{{ stats.openCount }}</span>
          <span class="stat-l">Waiting on customer</span>
        </button>
        <button class="stat" @click="filter = 'approved'">
          <span class="stat-n green tabular">{{ money(stats.wonTotal) }}</span>
          <span class="stat-l">Approved this month ({{ stats.wonCount }})</span>
        </button>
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

      <div v-else class="list">
        <NuxtLink v-for="q in quotes" :key="q.id" :to="`/q/${q.id}`" class="list-row">
          <span class="avatar" :class="q.status">{{ initials(q.customer.name) }}</span>
          <span class="grow">
            <span class="row" style="gap:8px">
              <strong class="ellipsis">{{ q.customer.name || 'No name yet' }}</strong>
            </span>
            <div class="sub">#{{ q.number }} · {{ q.title }} · {{ quoteDate(q) }}</div>
          </span>
          <span style="text-align:right">
            <div class="tabular" style="font-weight:700;font-size:15px;white-space:nowrap">{{ range(q) }}</div>
            <span class="chip" :class="q.status" style="margin-top:4px">{{ q.status }}</span>
          </span>
        </NuxtLink>
      </div>
    </div>

    <div v-if="choosing" class="sheet-backdrop" @click.self="choosing = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>New quote</h2><button class="btn ghost sm" @click="choosing = false">Cancel</button></div>
        <div class="tpls">
          <button v-for="t in state.templates" :key="t.id" class="tpl" @click="start(t.id)">
            <span class="tpl-cat">{{ t.category }}</span>
            <strong>{{ t.name }}</strong>
            <span class="muted">{{ t.options.length }} option{{ t.options.length === 1 ? '' : 's' }}<template v-if="t.options.length"> · from {{ money(Math.min(...t.options.map(optionTotal))) }}</template></span>
          </button>
          <button class="tpl blank" @click="start()">
            <span class="tpl-cat">Blank</span>
            <strong>Start from scratch</strong>
            <span class="muted">Build options from your pricebook</span>
          </button>
        </div>
        <NuxtLink to="/pricebook?tab=templates" class="btn ghost block" style="margin-top:8px">Manage templates</NuxtLink>
      </div>
    </div>
  </div>
</template>

<style scoped>
.new { border-radius: 22px; }
.stats { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 14px; }
.stat { display: grid; gap: 2px; text-align: left; background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; }
.stat-n { font-size: 24px; font-weight: 800; letter-spacing: -.02em; color: var(--navy); }
.stat-n.green { color: var(--green); }
.stat-l { font-size: 13px; color: var(--ink-3); font-weight: 600; }
.avatar { flex: 0 0 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: 15px; background: var(--navy-soft); color: var(--navy); }
.avatar.approved { background: var(--green-soft); color: var(--green); }
.avatar.sent { background: var(--blue-soft); color: var(--blue); }
.avatar.declined { background: var(--red-soft); color: var(--red); }
.hero-ico { width: 56px; height: 56px; border-radius: 16px; background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-size: 28px; margin: 0 auto 14px; }
.tpls { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; }
.tpl { display: grid; gap: 4px; text-align: left; padding: 16px; border-radius: 16px; border: 1px solid var(--line); background: #fff; min-height: 110px; align-content: start; }
.tpl:active { border-color: var(--blue); background: var(--blue-soft); }
.tpl strong { font-size: 17px; }
.tpl .muted { font-size: 13px; }
.tpl-cat { font-size: 11px; font-weight: 800; letter-spacing: .09em; text-transform: uppercase; color: var(--blue); }
.tpl.blank { border-style: dashed; background: var(--bg); }
</style>
