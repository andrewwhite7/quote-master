<script setup lang="ts">
import type { SavedCustomer } from '~/utils/types'
import { money } from '~/utils/helpers'
import { customerInitials, isDraftCustomer, quotesForCustomer } from '~/utils/customers'
import { rowIsSelected, splitSelectedId } from '~/utils/splitView'
import { emptyListCopy, filteredEmptyCopy, listEmptyKind } from '~/utils/emptyState'

const { state, newCustomer, deleteCustomer } = useStore()
const { can } = useSession()
const route = useRoute()
const router = useRouter()
const { show } = useAppToast()
const { search } = useCustomersBoardState()
const pendingDelete = ref<SavedCustomer | null>(null)
const selectedId = computed(() => splitSelectedId(route.path))

const list = computed(() => {
  const s = search.value.trim().toLowerCase()
  const d = s.replace(/\D/g, '')
  return [...state.customers]
    .filter((c) => !isDraftCustomer(c.id, state.draftCustomerIds))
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
  const c = newCustomer({}, true)
  router.push(`/customers/${c.id}`)
}
function remove(c: SavedCustomer) {
  if (!can.manage) return
  pendingDelete.value = c
}
function confirmRemove() {
  const c = pendingDelete.value
  if (!c) return
  pendingDelete.value = null
  const n = quotesForCustomer(state.quotes, c.id).length
  const undo = deleteCustomer(c.id)
  show(`${c.name || 'Customer'} deleted${n ? `; their ${n} quote${n > 1 ? 's' : ''} kept` : ''}`, { label: 'Undo', run: undo })
  if (selectedId.value === c.id) router.replace('/customers')
}
const initials = customerInitials
const customersKind = computed(() => listEmptyKind({
  total: state.customers.filter((c) => !isDraftCustomer(c.id, state.draftCustomerIds)).length,
  visible: list.value.length,
  query: search.value,
}))
const customersEmpty = computed(() => emptyListCopy('customers', can))
const customersFiltered = computed(() => filteredEmptyCopy({ query: search.value, noun: 'customers', hasFilters: false }))
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <div class="row">
        <h1 class="large-title" style="flex:1">Customers</h1>
        <UButton size="xl" icon="i-lucide-user-plus" class="min-h-[44px]" style="flex:0 0 auto" @click="add">Customer</UButton>
      </div>
      <UInput v-model="search" type="search" size="xl" icon="i-lucide-search" placeholder="Search name, phone, address" class="w-full" />

      <EmptyState v-if="customersKind === 'empty'" :icon="customersEmpty.icon" :title="customersEmpty.title">
        {{ customersEmpty.body }}
        <template v-if="customersEmpty.action" #action>
          <UButton size="xl" icon="i-lucide-user-plus" @click="add">{{ customersEmpty.action.label }}</UButton>
        </template>
      </EmptyState>
      <EmptyState v-else-if="customersKind === 'filtered'" :icon="customersFiltered.icon" :title="customersFiltered.title">
        {{ customersFiltered.body }}
        <template #action>
          <UButton size="xl" color="neutral" variant="outline" @click="search = ''">{{ customersFiltered.actionLabel }}</UButton>
        </template>
      </EmptyState>
      <div v-else class="list" style="margin-top:14px">
        <SwipeRow v-for="c in list" :key="c.id" :to="`/customers/${c.id}`" :selected="rowIsSelected(c.id, selectedId)" :actionable="can.manage" class="cline" @action="remove(c)">
          <span class="avatar">{{ initials(c.name) }}</span>
          <span class="grow">
            <strong class="c-name">{{ c.name || 'No name' }}</strong>
            <div class="sub">{{ [c.address, c.phone].filter(Boolean).join(' · ') || c.email || 'No details yet' }}</div>
          </span>
          <span v-if="stats.get(c.id)" class="c-trail">
            <div class="muted tabular c-count">{{ stats.get(c.id)!.quotes }} quote{{ stats.get(c.id)!.quotes > 1 ? 's' : '' }}</div>
            <div v-if="can.revenue && stats.get(c.id)!.won" class="tabular c-won">{{ money(stats.get(c.id)!.won) }}</div>
          </span>
          <UIcon name="i-lucide-chevron-right" class="chev size-5" />
        </SwipeRow>
      </div>
      <p v-if="can.manage && state.customers.length" class="muted swipe-hint">Swipe left on a customer to delete. Their quotes are kept.</p>
    </div>
    <div v-if="pendingDelete" class="sheet-backdrop" @click.self="pendingDelete = null">
      <div class="sheet" role="alertdialog" aria-labelledby="delete-customer-list-h">
        <div class="grab" />
        <h2 id="delete-customer-list-h">Delete {{ pendingDelete.name || 'this customer' }}?</h2>
        <p>Their saved customer and equipment records will be removed. Quotes and work history stay. You can restore this customer from Recently deleted within 30 days.</p>
        <button class="btn danger block" style="min-height:54px" @click="confirmRemove">Delete customer</button>
        <button class="btn block" style="margin-top:8px" @click="pendingDelete = null">Keep customer</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chev { flex: 0 0 auto; color: var(--sf-ink-3, var(--ink-3)); }
.cline { min-width: 0; border-bottom: 1px solid var(--sf-border, var(--line-2)); }
.cline:last-child { border-bottom: 0; }
.avatar { flex: 0 0 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: var(--text-body); background: var(--navy-soft); color: var(--navy); }
.c-name { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-width: 0; white-space: normal; overflow-wrap: anywhere; color: var(--sf-ink, var(--ink)); }
.c-trail { flex: 0 0 auto; text-align: right; white-space: nowrap; min-width: 0; }
.c-count { font-size: 13px; font-variant-numeric: tabular-nums; }
.c-won { font-weight: 700; color: var(--green); font-size: 14px; font-variant-numeric: tabular-nums; }
.swipe-hint { font-size: 13px; text-align: center; margin-top: 12px; color: var(--sf-ink-2, var(--ink-2)); }
@media (hover: hover) and (pointer: fine) {
  .swipe-hint { display: none; }
}
</style>
