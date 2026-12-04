<script setup lang="ts">
import type { SavedCustomer } from '~/utils/types'
import { money } from '~/utils/helpers'
import { quotesForCustomer } from '~/utils/customers'

const { state, newCustomer, deleteCustomer } = useStore()
const router = useRouter()
const { show } = useAppToast()
const search = ref('')
const pendingDelete = ref<SavedCustomer | null>(null)

const list = computed(() => {
  const s = search.value.trim().toLowerCase()
  const d = s.replace(/\D/g, '')
  return [...state.customers]
    .filter((c) => !s || [c.name, c.address, c.email].some((x) => x.toLowerCase().includes(s)) || (d.length >= 3 && c.phone.replace(/\D/g, '').includes(d)))
    .sort((a, b) => a.name.localeCompare(b.name))
})

// Per-customer totals, computed once per change rather than per row.
const stats = computed(() => {
  const m = new Map<string, { quotes: number, won: number }>()
  for (const q of state.quotes) {
    if (!q.customerId) continue
    const x = m.get(q.customerId) ?? { quotes: 0, won: 0 }
    x.quotes++
    if (q.status === 'approved') x.won += q.approval?.total ?? 0
    m.set(q.customerId, x)
  }
  return m
})

function add() {
  const c = newCustomer()
  router.push(`/customers/${c.id}`)
}
function remove(c: SavedCustomer) {
  pendingDelete.value = c
}
function confirmRemove() {
  const c = pendingDelete.value
  if (!c) return
  pendingDelete.value = null
  const n = quotesForCustomer(state.quotes, c.id).length
  const undo = deleteCustomer(c.id)
  show(`${c.name || 'Customer'} deleted${n ? `; their ${n} quote${n > 1 ? 's' : ''} kept` : ''}`, { label: 'Undo', run: undo })
}
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <div class="row">
        <h1 class="large-title" style="flex:1">Customers</h1>
        <button class="btn primary" style="border-radius:22px" @click="add">+ Customer</button>
      </div>
      <input v-model="search" class="input" type="search" placeholder="Search name, phone, address">

      <div v-if="!state.customers.length" class="card empty" style="margin-top:14px">
        <h2>No customers yet</h2>
        <p class="muted" style="margin:0 0 16px">Customers save automatically when you type them on a quote. You can also add one here.</p>
        <button class="btn primary" @click="add">Add customer</button>
      </div>
      <div v-else-if="!list.length" class="muted" style="text-align:center;padding:30px">No customers match.</div>
      <div v-else class="list" style="margin-top:14px">
        <SwipeRow v-for="c in list" :key="c.id" :to="`/customers/${c.id}`" class="cline" @action="remove(c)">
          <span class="avatar">{{ initials(c.name) }}</span>
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ c.name || 'No name' }}</strong>
            <div class="sub">{{ [c.address, c.phone].filter(Boolean).join(' · ') || c.email || 'No details yet' }}</div>
          </span>
          <span v-if="stats.get(c.id)" style="text-align:right;white-space:nowrap">
            <div class="muted" style="font-size:13px">{{ stats.get(c.id)!.quotes }} quote{{ stats.get(c.id)!.quotes > 1 ? 's' : '' }}</div>
            <div v-if="stats.get(c.id)!.won" class="tabular" style="font-weight:700;color:var(--green);font-size:14px">{{ money(stats.get(c.id)!.won) }}</div>
          </span>
          <span class="chev">›</span>
        </SwipeRow>
      </div>
      <p v-if="state.customers.length" class="muted" style="font-size:13px;text-align:center;margin-top:12px">Swipe left on a customer to delete. Their quotes are kept.</p>
    </div>
    <div v-if="pendingDelete" class="sheet-backdrop" @click.self="pendingDelete = null">
      <div class="sheet" role="alertdialog" aria-labelledby="delete-customer-list-h">
        <div class="grab" />
        <h2 id="delete-customer-list-h">Delete {{ pendingDelete.name || 'this customer' }}?</h2>
        <p>Their saved customer and equipment records will be removed. Quotes and work history stay.</p>
        <button class="btn danger block" style="min-height:54px" @click="confirmRemove">Delete customer</button>
        <button class="btn block" style="margin-top:8px" @click="pendingDelete = null">Keep customer</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cline { border-bottom: 1px solid var(--line-2); }
.cline:last-child { border-bottom: 0; }
.avatar { flex: 0 0 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: var(--text-body); background: var(--navy-soft); color: var(--navy); }
</style>
