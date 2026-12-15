<script setup lang="ts">
import { money, quoteDate } from '~/utils/helpers'
import { invoiceSends } from '~/utils/invoiceTimeline'
import { invoiceLabel } from '~/utils/jobs'
import { balanceOf } from '~/utils/payments'
import { INVOICE_STATUS } from '~/utils/status'

const { state } = useStore()
const { can } = useSession()
const filters = { all: 'All', unpaid: 'Unpaid', paid: 'Paid' } as const
const filter = ref<'all' | 'unpaid' | 'paid'>('all')
const search = ref('')
const invoices = computed(() => {
  if (!can.revenue) return []
  const s = search.value.trim().toLowerCase()
  return state.invoices.filter((i) =>
    (filter.value === 'all' || (filter.value === 'paid' ? i.status === 'paid' : i.status !== 'paid'))
    && (!s || [i.customer.name, invoiceLabel(i.number), String(i.number)].some((x) => x.toLowerCase().includes(s))))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
})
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
      <EmptyState v-if="!state.invoices.length" icon="i-lucide-receipt" title="No invoices yet">
        Invoices show up here when a job is completed. Quick bill is for work you’ve already done.
        <template #action><UButton to="/invoices/quick-bill" variant="outline" size="lg" icon="i-lucide-plus" class="new">Quick bill</UButton></template>
      </EmptyState>
      <p v-else-if="!invoices.length" class="no-match"><UIcon name="i-lucide-search-x" class="size-6" />No invoices match.</p>
      <div v-else class="list">
        <NuxtLink v-for="i in invoices" :key="i.id" :to="`/invoices/${i.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ i.customer.name || 'No name' }}</strong>
            <span class="sub" style="display:block">{{ invoiceLabel(i.number) }} · {{ quoteDate(i) }}</span>
            <span v-if="i.status !== 'paid'" class="muted block text-sm">{{ invoiceSends(i).length ? 'Sent' : 'Not sent yet' }}</span>
            <StatusBadge :status="INVOICE_STATUS[i.status]" class="mt-1" />
          </span>
          <span class="amounts tabular">
            <strong>{{ money(i.total) }}</strong>
            <span>Balance due {{ money(balanceOf(i)) }}</span>
          </span>
        </NuxtLink>
      </div>
    </template>
    <p v-else class="muted">Invoices are available to owners and admins.</p>
  </div>
</template>

<style scoped>
.new { flex: 0 0 auto; min-height: 44px; }
.no-match { display: grid; justify-items: center; gap: 8px; color: var(--ink-3); padding: 30px; margin: 0; }
.amounts { flex: 0 1 auto; min-width: 0; display: grid; justify-items: end; text-align: right; overflow-wrap: anywhere; }
.amounts span { color: var(--ink-3); font-size: var(--text-md); }
</style>
