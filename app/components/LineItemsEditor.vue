<script setup lang="ts">
// Simple line items for jobs: name, qty, price. Add from the pricebook or a custom line.
import type { CatalogItem, LineItem } from '~/utils/types'
import { itemsTotal, lineFromCatalog, money, uid } from '~/utils/helpers'

const items = defineModel<LineItem[]>({ required: true })
const { can } = useSession()
const picking = ref(false)

function add(c: CatalogItem | null, variantId?: string) {
  picking.value = false
  const line: LineItem = c ? lineFromCatalog(c, variantId) : { id: uid(), name: '', qty: 1, price: 0 }
  if (!can.revenue) {
    line.price = 0
    delete line.cost
  }
  items.value.push(line)
}
const remove = (i: number) => items.value.splice(i, 1)
</script>

<template>
  <div class="items-ed">
    <div v-if="items.length" class="list">
      <div v-for="(it, i) in items" :key="it.id" class="li">
        <input v-model="it.name" class="input bare li-name" placeholder="Item or service" aria-label="Item name">
        <label class="li-qty"><span class="sr">Qty</span><input v-model.number="it.qty" class="input" type="number" inputmode="decimal" min="0" step="1" aria-label="Quantity"></label>
        <label v-if="can.revenue" class="li-price"><span class="sr">Price</span><input v-model.number="it.price" class="input" type="number" inputmode="decimal" step="0.01" aria-label="Price"></label>
        <span v-if="can.revenue" class="li-total tabular">{{ money((Number(it.qty) || 0) * (Number(it.price) || 0)) }}</span>
        <button type="button" class="btn ghost sm li-x" :aria-label="`Remove ${it.name || 'item'}`" @click="remove(i)">×</button>
      </div>
      <div v-if="can.revenue" class="li total">
        <strong style="flex:1">Total</strong>
        <strong class="tabular job-total">{{ money(itemsTotal(items)) }}</strong>
      </div>
    </div>
    <p v-else class="muted" style="margin:0 4px 8px">No line items yet.</p>
    <button type="button" class="btn soft block" style="margin-top:8px" @click="picking = true">+ Add item</button>
    <CatalogPicker v-if="picking" title="Add to job" :show-prices="can.revenue" @pick="add" @close="picking = false" />
  </div>
</template>

<style scoped>
.li { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--line-2); }
.li:last-child { border-bottom: 0; }
.li-name { flex: 1; min-width: 0; }
.li-qty { flex: 0 0 64px; }
.li-price { flex: 0 0 100px; }
.li-qty .input, .li-price .input { text-align: right; padding-left: 8px; padding-right: 8px; }
.li-total { flex: 0 0 84px; text-align: right; font-weight: 700; }
.li-x { flex: 0 0 44px; padding: 0; font-size: var(--qm-text-2xl); color: var(--color-text-muted); }
.li.total { background: var(--bg); font-size: var(--qm-text-lg); padding: 14px 12px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
@media (max-width: 560px) {
  .li { flex-wrap: wrap; }
  .li-name { flex: 1 0 100%; }
  .li-total { flex: 1; }
}
</style>
