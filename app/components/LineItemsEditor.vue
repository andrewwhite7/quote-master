<script setup lang="ts">
// Simple line items for jobs: name, qty, price. Add from the pricebook or a custom line.
import type { CatalogItem, LineItem } from '~/utils/types'
import { itemsTotal, lineFromCatalog, money, uid } from '~/utils/helpers'

const items = defineModel<LineItem[]>({ required: true })
const props = defineProps<{ problem?: '' | 'name' | 'money', problemMessage?: string }>()
const { can } = useSession()
const picking = ref(false)
const nameEls: HTMLInputElement[] = []
const qtyEls: HTMLInputElement[] = []
const priceEls: HTMLInputElement[] = []
function setEl(list: HTMLInputElement[], i: number, el: unknown) {
  if (el instanceof HTMLInputElement) list[i] = el
}
const qtyBad = (it: LineItem) => props.problem === 'money' && (!Number.isFinite(Number(it.qty)) || Number(it.qty) <= 0)
const priceBad = (it: LineItem) => props.problem === 'money' && !qtyBad(it) && (!Number.isFinite(Number(it.price)) || Number(it.price) <= 0)
const nameBad = (it: LineItem) => props.problem === 'name' && !it.name.trim()
function focusProblem(kind: 'name' | 'money') {
  if (kind === 'name') {
    const i = items.value.findIndex((it) => !it.name.trim())
    nameEls[i >= 0 ? i : 0]?.focus()
    return
  }
  const q = items.value.findIndex((it) => !Number.isFinite(Number(it.qty)) || Number(it.qty) <= 0)
  if (q >= 0) { qtyEls[q]?.focus(); return }
  const p = items.value.findIndex((it) => !Number.isFinite(Number(it.price)) || Number(it.price) <= 0)
  priceEls[p >= 0 ? p : 0]?.focus()
}
defineExpose({ focusProblem })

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
function costNum(raw: string): number | undefined {
  if (raw.trim() === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return undefined
  return n
}
</script>

<template>
  <div class="items-ed">
    <div v-if="items.length" class="list">
      <div v-for="(it, i) in items" :key="it.id" class="li">
        <input v-model="it.name" class="input bare li-name" placeholder="Item or service" aria-label="Item name" :ref="(el) => setEl(nameEls, i, el)" :aria-invalid="nameBad(it) ? 'true' : undefined" :aria-describedby="nameBad(it) ? 'line-problem' : undefined">
        <label class="li-qty"><span class="sr">Qty</span><input v-model.number="it.qty" class="input" type="number" inputmode="decimal" min="0" step="1" aria-label="Quantity" :ref="(el) => setEl(qtyEls, i, el)" :aria-invalid="qtyBad(it) ? 'true' : undefined" :aria-describedby="qtyBad(it) ? 'line-problem' : undefined"></label>
        <label v-if="can.revenue" class="li-price"><span class="sr">Price</span><input v-model.number="it.price" class="input" type="number" inputmode="decimal" step="0.01" aria-label="Price" :ref="(el) => setEl(priceEls, i, el)" :aria-invalid="priceBad(it) ? 'true' : undefined" :aria-describedby="priceBad(it) ? 'line-problem' : undefined"></label>
        <label v-if="can.revenue" class="li-cost"><span class="sr">Unit cost</span><input :value="it.cost ?? ''" class="input" type="number" inputmode="decimal" min="0" step="0.01" aria-label="Unit cost" placeholder="Cost" @input="it.cost = costNum(($event.target as HTMLInputElement).value)"></label>
        <span v-if="can.revenue" class="li-total tabular">{{ money(itemsTotal([it])) }}</span>
        <button type="button" class="btn ghost sm li-x" :aria-label="`Remove ${it.name || 'item'}`" @click="remove(i)">×</button>
        <LineDiscountEditor v-if="can.revenue" :line="it" />
      </div>
      <div v-if="can.revenue" class="li total">
        <strong style="flex:1">Total</strong>
        <strong class="tabular job-total">{{ money(itemsTotal(items)) }}</strong>
      </div>
    </div>
    <p v-else class="muted" style="margin:0 4px 8px">No line items yet.</p>
    <p v-if="problem && problemMessage" id="line-problem" class="field-err" role="alert">{{ problemMessage }}</p>
    <button type="button" class="btn soft block" style="margin-top:8px" @click="picking = true">+ Add item</button>
    <CatalogPicker v-if="picking" title="Add to job" :show-prices="can.revenue" @pick="add" @close="picking = false" />
  </div>
</template>

<style scoped>
.li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--line-2); }
.li:last-child { border-bottom: 0; }
.li-name { flex: 1; min-width: 0; }
.li-qty { flex: 0 0 64px; }
.li-price, .li-cost { flex: 0 0 100px; }
.li-qty .input, .li-price .input, .li-cost .input { text-align: right; padding-left: 8px; padding-right: 8px; }
.li-total { flex: 0 0 84px; text-align: right; font-weight: 700; }
.li-x { flex: 0 0 44px; padding: 0; font-size: var(--qm-text-2xl); color: var(--color-text-muted); }
.li.total { background: var(--bg); font-size: var(--qm-text-lg); padding: 14px 12px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.field-err { color: var(--red); font-weight: 600; margin: 8px 4px 0; }
@media (max-width: 560px) {
  .li { flex-wrap: wrap; }
  .li-name { flex: 1 0 100%; }
  .li-total { flex: 1; }
}
</style>
