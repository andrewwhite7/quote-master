<script setup lang="ts">
import { money, quoteDate } from '~/utils/helpers'
import { invoiceSends } from '~/utils/invoiceTimeline'
import { invoiceLabel } from '~/utils/jobs'
import { balanceOf, statusOf } from '~/utils/payments'
import { INVOICE_STATUS } from '~/utils/status'
import { emptyListCopy, filteredEmptyCopy, listEmptyKind } from '~/utils/emptyState'
import { invoiceCustomer } from '~/utils/jobCustomer'

const { state } = useStore()
const { can } = useSession()
const filters = { all: 'All', unpaid: 'Unpaid', paid: 'Paid' } as const
const filter = ref<'all' | 'unpaid' | 'paid'>('all')
const search = ref('')
const invoices = computed(() => {
  if (!can.revenue) return []
  const s = search.value.trim().toLowerCase()
  return state.invoices.filter((i) =>
    (filter.value === 'all' || (filter.value === 'paid' ? statusOf(i) === 'paid' : statusOf(i) !== 'paid'))
    && (!s || [invoiceCustomer(i, state.jobs.find((j) => j.id === i.jobId)).name, invoiceLabel(i.number), String(i.number)].some((x) => x.toLowerCase().includes(s))))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
})
const invoicesKind = computed(() => listEmptyKind({
  total: can.revenue ? state.invoices.length : 0,
  visible: invoices.value.length,
  query: search.value,
  filtered: filter.value !== 'all',
}))
const invoicesEmpty = computed(() => emptyListCopy('invoices', can))
const invoicesFiltered = computed(() => filteredEmptyCopy({
  query: search.value,
  noun: 'invoices',
  hasFilters: filter.value !== 'all',
}))
function resetInvoiceFilters() {
  search.value = ''
  filter.value = 'all'
}
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <div class="row">
      <h1 class="large-title" style="flex:1">Invoices</h1>
      <UButton v-if="can.revenue" to="/invoices/quick-bill" variant="outline" size="lg" icon="i-lucide-plus" class="new">Quick bill</UButton>
    </div>
    <template v-if="can.revenue">
      <UInput v-model="search" type="search" size="xl" icon="i-lucide-search" placeholder="Search customer or invoice #" class="w-full" />
      <div class="pills" style="margin:12px 0 14px" role="group" aria-label="Show">
        <button v-for="(label, f) in filters" :key="f" :class="{ on: filter === f }" :aria-pressed="filter === f" @click="filter = f">{{ label }}</button>
      </div>
      <EmptyState v-if="invoicesKind === 'empty'" :icon="invoicesEmpty.icon" :title="invoicesEmpty.title">
        {{ invoicesEmpty.body }}
        <template v-if="invoicesEmpty.action" #action>
          <UButton :to="invoicesEmpty.action.to" size="xl" icon="i-lucide-plus">{{ invoicesEmpty.action.label }}</UButton>
        </template>
      </EmptyState>
      <EmptyState v-else-if="invoicesKind === 'filtered'" :icon="invoicesFiltered.icon" :title="invoicesFiltered.title">
        {{ invoicesFiltered.body }}
        <template #action>
          <UButton size="xl" color="neutral" variant="outline" @click="resetInvoiceFilters">{{ invoicesFiltered.actionLabel }}</UButton>
        </template>
      </EmptyState>
      <div v-else class="list">
        <NuxtLink v-for="i in invoices" :key="i.id" :to="`/invoices/${i.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ invoiceCustomer(i, state.jobs.find((j) => j.id === i.jobId)).name || 'No name' }}</strong>
            <span class="sub" style="display:block">{{ invoiceLabel(i.number) }} · {{ quoteDate(i) }}</span>
            <span v-if="statusOf(i) !== 'paid'" class="muted block text-sm">{{ invoiceSends(i).length ? 'Sent' : 'Not sent yet' }}</span>
            <StatusBadge :status="INVOICE_STATUS[statusOf(i)]" class="mt-1" />
          </span>
          <span class="amounts tabular">
            <strong>{{ money(i.total) }}</strong>
            <span>Balance due {{ money(balanceOf(i)) }}</span>
          </span>
        </NuxtLink>
      </div>
    </template>
    <EmptyState v-else icon="i-lucide-receipt" title="Invoices stay with the office">
      Owners and admins create invoices. Open a job you're assigned to when you need to record a payment.
    </EmptyState>
  </div>
</template>

<style scoped>
.new { flex: 0 0 auto; min-height: 44px; }
.amounts { flex: 0 1 auto; min-width: 0; display: grid; justify-items: end; text-align: right; overflow-wrap: anywhere; }
.amounts span { color: var(--ink-3); font-size: var(--text-md); }
</style>
