<script setup lang="ts">
import type { QuoteStatus } from '~/utils/types'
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

function range(q: typeof state.quotes[number]) {
  if (q.approval) return money(q.approval.total)
  const t = q.options.map(optionTotal)
  if (!t.length) return '-'
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)} - ${money(hi)}`
}

function start(templateId?: string) {
  const q = newQuote(templateId)
  router.push(`/q/${q.id}`)
}
</script>

<template>
  <div>
    <header class="topbar">
      <h1>Quotes</h1>
      <NuxtLink to="/templates" class="btn ghost sm">Templates</NuxtLink>
      <NuxtLink to="/settings" class="btn ghost sm">Settings</NuxtLink>
    </header>

    <div class="page">
      <div class="row" style="gap:8px">
        <input v-model="search" class="input" placeholder="Search name, address, #">
      </div>
      <div class="filters">
        <button v-for="f in ['all', 'draft', 'sent', 'approved', 'declined'] as const" :key="f" :class="{ on: filter === f }" @click="filter = f">{{ f }}</button>
      </div>

      <div v-if="!state.quotes.length" class="empty card">
        <h2>No quotes yet</h2>
        <p class="muted">Tap a template below to start one. It takes about ten seconds.</p>
      </div>

      <NuxtLink v-for="q in quotes" :key="q.id" :to="`/q/${q.id}`" class="card qrow">
        <div style="min-width:0;flex:1">
          <div class="row" style="gap:8px">
            <strong class="ellipsis">{{ q.customer.name || 'No name' }}</strong>
            <span class="chip" :class="q.status">{{ q.status }}</span>
          </div>
          <div class="muted ellipsis" style="font-size:14px;margin-top:2px">#{{ q.number }} · {{ q.title }} · {{ quoteDate(q) }}</div>
        </div>
        <div class="tabular" style="font-weight:700;white-space:nowrap">{{ range(q) }}</div>
      </NuxtLink>
    </div>

    <!-- New quote launcher -->
    <div class="fab-wrap no-print">
      <div v-if="choosing" class="launcher card">
        <button v-for="t in state.templates" :key="t.id" class="launch" @click="start(t.id)">
          <strong>{{ t.name }}</strong>
          <span class="muted">{{ t.options.length }} options</span>
        </button>
        <button class="launch" @click="start()">
          <strong>Blank quote</strong>
          <span class="muted">Start from scratch</span>
        </button>
      </div>
      <button class="fab" :class="{ open: choosing }" @click="choosing = !choosing">
        <span>+</span> {{ choosing ? 'Close' : 'New quote' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.filters { display: flex; gap: 6px; margin: 10px 0 14px; overflow-x: auto; scrollbar-width: none; }
.filters button { border: 1px solid var(--line); background: #fff; border-radius: 999px; padding: 6px 12px; font-size: 14px; font-weight: 600; text-transform: capitalize; }
.filters button.on { background: var(--navy); color: #fff; border-color: var(--navy); }
.qrow { display: flex; align-items: center; gap: 12px; padding: 14px 16px; margin-bottom: 8px; }
.qrow:active { transform: scale(.99); }
.ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.empty { padding: 32px 20px; text-align: center; }
.fab-wrap { position: fixed; right: 16px; bottom: calc(var(--safe-bottom) + 16px); z-index: 30; display: flex; flex-direction: column; align-items: flex-end; gap: 10px; }
.fab {
  height: 56px; padding: 0 22px; border-radius: 28px; border: 0; background: var(--navy); color: #fff;
  font-weight: 700; font-size: 17px; box-shadow: 0 8px 24px rgba(27, 58, 92, .4); display: flex; align-items: center; gap: 8px;
}
.fab span { font-size: 26px; line-height: 1; transition: transform .2s; }
.fab.open span { transform: rotate(45deg); }
.launcher { width: min(320px, calc(100vw - 32px)); padding: 6px; animation: up .18s ease; }
.launch { display: grid; width: 100%; text-align: left; gap: 2px; background: none; border: 0; padding: 14px; border-radius: 12px; font-size: 16px; }
.launch:active { background: var(--bg); }
.launch .muted { font-size: 13px; }
</style>
