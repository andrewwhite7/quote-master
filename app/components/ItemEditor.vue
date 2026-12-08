<script setup lang="ts">
// Create or edit one pricebook item. Works on a copy; nothing is saved until "Save".
import type { CatalogItem } from '~/utils/types'
import { uid } from '~/utils/helpers'

const props = defineProps<{ item?: CatalogItem, defaultCategory?: string }>()
const emit = defineEmits<{ close: [] }>()
const { state, syncCatalogItem } = useStore()
const { can } = useSession()

const isNew = !props.item
const d = reactive<CatalogItem>(props.item
  ? structuredClone(toRaw(props.item))
  : { id: uid(), category: props.defaultCategory || '', name: '', description: '', price: 0, cost: undefined, unit: '', variants: [] })
if (!d.variants) d.variants = []

const categories = computed(() => [...new Set(state.catalog.map((c) => c.category).filter(Boolean))])
const hasVariants = computed(() => d.variants!.length > 0)
const gm = (price: number, cost?: number) => (price > 0 && cost ? Math.round(((price - cost) / price) * 100) : null)

const num = (v: string) => (v === '' ? undefined : Number(v))
function addVariant() {
  d.variants!.push({ id: uid(), name: '', price: d.price || 0, cost: d.cost })
}
const valid = computed(() => d.name.trim() && d.category.trim() && (!hasVariants.value || d.variants!.every((v) => v.name.trim())))

/** The structured term the warranty register records when this item is sold. */
const termChoice = computed({
  get: () => (d.warrantyMonths === undefined ? '' : d.warrantyMonths === null ? 'lifetime' : String(d.warrantyMonths)),
  set: (v: string) => { d.warrantyMonths = v === '' ? undefined : v === 'lifetime' ? null : Number(v) },
})

function save() {
  if (hasVariants.value) {
    // Base price = cheapest variant, so lists and sorting still make sense.
    const cheapest = d.variants!.reduce((a, b) => (b.price < a.price ? b : a))
    d.price = cheapest.price
    d.cost = cheapest.cost
  }
  const clean = { ...toRaw(d), name: d.name.trim(), category: d.category.trim(), variants: hasVariants.value ? toRaw(d.variants) : undefined }
  const i = state.catalog.findIndex((c) => c.id === d.id)
  if (i >= 0) state.catalog.splice(i, 1, clean)
  else state.catalog.push(clean)

  // Templates and draft quotes hold their own copy of each item. Offer to update them.
  const r = syncCatalogItem(clean, true)
  if (r.changed) {
    const where = [r.templates && `${r.templates} template${r.templates > 1 ? 's' : ''}`, r.drafts && `${r.drafts} draft quote${r.drafts > 1 ? 's' : ''}`].filter(Boolean).join(' and ')
    if (confirm(`"${clean.name}" is used in ${where}. Update them with these changes?\n\nSent and approved quotes are never changed.`)) syncCatalogItem(clean)
  }
  emit('close')
}
function remove() {
  if (!confirm(`Delete "${d.name}" from the pricebook? Quotes and templates that already use it keep their copy.`)) return
  const i = state.catalog.findIndex((c) => c.id === d.id)
  if (i >= 0) state.catalog.splice(i, 1)
  emit('close')
}
</script>

<template>
  <div class="sheet-backdrop" @click.self="emit('close')">
    <div class="sheet">
      <div class="grab" />
      <div class="sheet-head">
        <UButton color="neutral" variant="ghost" size="xl" class="min-h-11" style="padding-left:0" @click="emit('close')">Cancel</UButton>
        <h2 style="text-align:center">{{ isNew ? 'New item' : 'Edit item' }}</h2>
        <UButton v-if="can.manage" size="xl" class="min-h-11" :disabled="!valid" @click="save">Save</UButton>
        <span v-else style="width:60px" />
      </div>

      <div style="display:grid;gap:14px">
        <label class="field"><span>Name</span><input v-model="d.name" class="input" placeholder="e.g. Torsion Spring" autofocus></label>
        <div class="grid2">
          <label class="field">
            <span>Category</span>
            <input v-model="d.category" class="input" list="qm-cats" placeholder="Pick or type a new one">
            <datalist id="qm-cats"><option v-for="c in categories" :key="c" :value="c" /></datalist>
          </label>
          <label class="field"><span>Unit (optional)</span><input v-model="d.unit" class="input" placeholder="each, pair, ft"></label>
        </div>
        <label class="field"><span>Description the customer sees (optional)</span><textarea v-model="d.description" class="input" rows="2" placeholder="What it is and why it matters" /></label>
        <label class="field">
          <span>Warranty (optional)</span>
          <input v-model="d.warranty" class="input" placeholder="e.g. 5-year spring warranty, 1-year labor">
        </label>
        <label class="field">
          <span>Warranty term (what the register records)</span>
          <select v-model="termChoice" class="input">
            <option value="">Not stated — recorded as no warranty</option>
            <option value="0">No warranty</option>
            <option value="12">1 year</option>
            <option value="24">2 years</option>
            <option value="36">3 years</option>
            <option value="60">5 years</option>
            <option value="120">10 years</option>
            <option value="lifetime">Lifetime</option>
          </select>
        </label>

        <template v-if="!hasVariants">
          <div class="grid2 prices">
            <label class="field"><span>Price</span><div class="money-in"><span>$</span><input :value="d.price" class="input" inputmode="decimal" @input="d.price = num(($event.target as HTMLInputElement).value) ?? 0"></div></label>
            <label v-if="can.manage" class="field"><span>Your cost <em v-if="gm(d.price, d.cost) !== null" class="gm">{{ gm(d.price, d.cost) }}% GM</em></span><div class="money-in"><span>$</span><input :value="d.cost ?? ''" class="input" inputmode="decimal" placeholder="optional" @input="d.cost = num(($event.target as HTMLInputElement).value)"></div></label>
          </div>
        </template>

        <div>
          <div class="row" style="margin-bottom:8px">
            <div>
              <strong>Options for this item</strong>
              <div class="muted" style="font-size:13px">Sizes, grades, colors… each with its own price. You'll pick one when adding it to a quote.</div>
            </div>
          </div>
          <div v-for="(v, i) in d.variants" :key="v.id" class="variant">
            <input v-model="v.name" class="input" placeholder="Option name, e.g. .225 x 2 x 30">
            <div class="v-nums">
              <div class="money-in"><span>$</span><input :value="v.price" class="input" inputmode="decimal" aria-label="Price" @input="v.price = num(($event.target as HTMLInputElement).value) ?? 0"></div>
              <div v-if="can.manage" class="money-in cost"><span>$</span><input :value="v.cost ?? ''" class="input" inputmode="decimal" placeholder="cost" aria-label="Cost" @input="v.cost = num(($event.target as HTMLInputElement).value)"></div>
              <span v-if="can.manage" class="gm-slot"><em v-if="gm(v.price, v.cost) !== null" class="gm">{{ gm(v.price, v.cost) }}%</em></span>
              <UButton color="error" variant="ghost" size="xl" class="min-h-11 min-w-11" icon="i-lucide-x" aria-label="Remove option" @click="d.variants!.splice(i, 1)" />
            </div>
          </div>
          <button class="btn soft block" @click="addVariant">+ Add {{ hasVariants ? 'another' : 'an' }} option</button>
        </div>

        <button v-if="!isNew && can.manage" class="btn danger block" style="margin-top:8px" @click="remove">Delete item</button>
        <p v-if="!can.manage" class="muted" style="font-size:13px;text-align:center;margin:6px 0 0">Only owners and admins can change the pricebook.</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sheet-head h2 { font-size: var(--qm-text-lg); }
.gm { font-style: normal; font-size: var(--qm-text-xs); font-weight: 700; color: var(--green); background: var(--green-soft); padding: 2px 7px; border-radius: var(--radius-full); margin-left: 6px; }
.variant { display: grid; gap: 8px; padding: 10px; background: var(--bg); border-radius: var(--qm-radius-md); margin-bottom: 8px; }
.variant .input { background: var(--color-surface); }
.v-nums { display: flex; gap: 8px; align-items: center; }
.v-nums .money-in { flex: 1; min-width: 0; }
.cost .input { color: var(--ink-2); }
.gm-slot { width: 46px; text-align: center; }
.gm-slot .gm { margin: 0; }
@media (max-width: 560px) {
  .v-nums { flex-wrap: wrap; }
  .v-nums .money-in { flex: 1 1 110px; }
}
</style>
