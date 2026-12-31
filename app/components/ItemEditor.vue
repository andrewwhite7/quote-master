<script setup lang="ts">
// Create or edit one pricebook item. Works on a copy; nothing is saved until "Save".
import type { CatalogItem } from '~/utils/types'
import type { HandSetChoice } from '~/utils/catalogPush'
import { money, uid } from '~/utils/helpers'

const props = defineProps<{ item?: CatalogItem, defaultCategory?: string }>()
const emit = defineEmits<{ close: [] }>()
const { state, syncCatalogItem } = useStore()
const { can } = useSession()
const { copy } = useTrade()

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

const chooser = ref<{
  clean: CatalogItem
  previous?: CatalogItem
  handSet: HandSetChoice[]
  templates: number
  drafts: number
} | null>(null)
const picked = ref<string[]>([])
const chooserEl = ref<HTMLElement | null>(null)
const allOn = computed(() => !!chooser.value && chooser.value.handSet.length > 0 && picked.value.length === chooser.value.handSet.length)
const someOn = computed(() => picked.value.length > 0 && !allOn.value)
const selectAllValue = computed(() => (allOn.value ? true : someOn.value ? 'indeterminate' as const : false))
const updateCount = computed(() => {
  const pending = chooser.value
  if (!pending) return 0
  return syncCatalogItem(pending.clean, true, { previous: pending.previous, overwrite: new Set(picked.value) }).lines
})
const updateLabel = computed(() => `Save pricebook and update ${updateCount.value === 1 ? '1 line' : `${updateCount.value} lines`}`)

function usedWhere(templates: number, drafts: number) {
  return [templates && `${templates} template${templates > 1 ? 's' : ''}`, drafts && `${drafts} draft quote${drafts > 1 ? 's' : ''}`].filter(Boolean).join(' and ')
}
function writeCatalog(clean: CatalogItem) {
  const i = state.catalog.findIndex((c) => c.id === clean.id)
  if (i >= 0) state.catalog.splice(i, 1, clean)
  else state.catalog.push(clean)
}
function rowLabel(row: HandSetChoice) {
  return `Replace the current price on ${row.place}, ${row.optionLabel}, ${row.lineName}. Current ${money(row.currentPrice)}. New ${money(row.nextPrice)}.`
}
function onSelectAll(value: boolean | 'indeterminate') {
  if (!chooser.value) return
  picked.value = value === true ? chooser.value.handSet.map((h) => h.key) : []
}
function onRow(key: string, value: boolean | 'indeterminate') {
  const on = value === true
  picked.value = on ? (picked.value.includes(key) ? picked.value : [...picked.value, key]) : picked.value.filter((k) => k !== key)
}
function focusables(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]')]
    .filter((el) => !el.hasAttribute('disabled') && el.tabIndex !== -1)
}
function holdPage() {
  document.getElementById('__nuxt')?.setAttribute('inert', '')
}
function releasePage() {
  document.getElementById('__nuxt')?.removeAttribute('inert')
}
async function focusChooser() {
  await nextTick()
  if (!chooser.value) return
  holdPage()
  const root = chooserEl.value
  if (!root) return
  const items = focusables(root)
  ;(items[0] ?? root).focus()
}
function backToEditing() {
  releasePage()
  chooser.value = null
  nextTick(() => document.querySelector<HTMLElement>('.sheet-head button')?.focus())
}
function savePricebookOnly() {
  const pending = chooser.value
  if (!pending) return
  releasePage()
  chooser.value = null
  writeCatalog(pending.clean)
  emit('close')
}
function applyChooser() {
  const pending = chooser.value
  if (!pending) return
  const overwrite = new Set(picked.value)
  releasePage()
  chooser.value = null
  writeCatalog(pending.clean)
  syncCatalogItem(pending.clean, false, { previous: pending.previous, overwrite })
  emit('close')
}
function onChooserKey(e: KeyboardEvent) {
  if (!chooser.value || !chooserEl.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    backToEditing()
    return
  }
  if (e.key !== 'Tab') return
  const items = focusables(chooserEl.value)
  if (!items.length) return
  const first = items[0]!
  const last = items[items.length - 1]!
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}
onMounted(() => window.addEventListener('keydown', onChooserKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onChooserKey)
  releasePage()
})

function preparedItem() {
  if (hasVariants.value) {
    // Base price = cheapest variant, so lists and sorting still make sense.
    const cheapest = d.variants!.reduce((a, b) => (b.price < a.price ? b : a))
    d.price = cheapest.price
    d.cost = cheapest.cost
  }
  const clean = { ...toRaw(d), name: d.name.trim(), category: d.category.trim(), variants: hasVariants.value ? toRaw(d.variants) : undefined }
  // Priced by the owner: no longer a starter placeholder ("Set price" badge goes away).
  if (clean.starter && (clean.price > 0 || clean.variants?.some((v) => v.price > 0))) delete clean.starter
  const previous = props.item ? structuredClone(toRaw(props.item)) : undefined
  return { clean, previous }
}
function confirmPush(clean: CatalogItem, templates: number, drafts: number) {
  const where = usedWhere(templates, drafts)
  return confirm(`"${clean.name}" is used in ${where}. Update them with these changes?\n\nSent and approved quotes are never changed.`)
}
function save() {
  const { clean, previous } = preparedItem()
  const plan = syncCatalogItem(clean, true, { previous })
  if (!plan.changed && !plan.handSet.length) {
    writeCatalog(clean)
    emit('close')
    return
  }
  // The sheet already offers save-only and back to editing, so the browser
  // confirm is only for a push that has no hand-set prices to choose.
  if (plan.handSet.length) {
    chooser.value = { clean, previous, handSet: plan.handSet, templates: plan.templates, drafts: plan.drafts }
    picked.value = []
    void focusChooser()
    return
  }
  if (!confirmPush(clean, plan.templates, plan.drafts)) {
    writeCatalog(clean)
    emit('close')
    return
  }
  writeCatalog(clean)
  syncCatalogItem(clean, false, { previous })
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
        <label class="field"><span>Name</span><input v-model="d.name" class="input" :placeholder="copy.itemNamePlaceholder" autofocus></label>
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
          <input v-model="d.warranty" class="input" :placeholder="copy.warrantyPlaceholder">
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
            <label v-if="can.manage" class="field"><span>Unit cost <em v-if="gm(d.price, d.cost) !== null" class="gm">{{ gm(d.price, d.cost) }}% GM</em></span><div class="money-in"><span>$</span><input :value="d.cost ?? ''" class="input" inputmode="decimal" placeholder="optional" aria-label="Unit cost" data-testid="unit-cost" @input="d.cost = num(($event.target as HTMLInputElement).value)"></div></label>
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

  <Teleport to="body">
    <div v-if="chooser" class="sheet-backdrop catalog-push" @click.self="backToEditing">
      <div ref="chooserEl" class="sheet catalog-push-sheet" role="dialog" aria-modal="true" aria-labelledby="catalog-push-h" tabindex="-1">
        <h2 id="catalog-push-h">Custom prices</h2>
        <p class="push-lead">
          <strong>{{ chooser.clean.name }}</strong> is used in {{ usedWhere(chooser.templates, chooser.drafts) }}.
          Lines still at the old price update on their own. Check a line to replace its current price.
          Sent and approved quotes are never changed.
        </p>
        <UCheckbox
          :model-value="selectAllValue"
          size="xl"
          class="push-check"
          label="Overwrite all custom prices"
          aria-label="Overwrite all custom prices"
          @update:model-value="onSelectAll"
        />
        <div class="push-list">
          <UCheckbox
            v-for="row in chooser.handSet"
            :key="row.key"
            :model-value="picked.includes(row.key)"
            size="xl"
            class="push-check"
            :aria-label="rowLabel(row)"
            @update:model-value="onRow(row.key, $event)"
          >
            <template #label>
              <span class="push-place">{{ row.place }}</span>
              <span class="push-line">{{ row.optionLabel }} · {{ row.lineName }}</span>
              <span class="push-prices tabular">
                <span>Current {{ money(row.currentPrice) }}</span>
                <UIcon name="i-lucide-arrow-right" class="push-arrow size-4" aria-hidden="true" />
                <span>New {{ money(row.nextPrice) }}</span>
              </span>
            </template>
          </UCheckbox>
        </div>
        <div class="push-actions">
          <UButton block size="xl" class="push-btn" :disabled="updateCount === 0" @click="applyChooser">{{ updateLabel }}</UButton>
          <UButton block size="xl" color="neutral" variant="outline" class="push-btn" @click="savePricebookOnly">Save pricebook only</UButton>
          <UButton block size="xl" color="neutral" variant="ghost" class="push-btn" @click="backToEditing">Back to editing</UButton>
        </div>
      </div>
    </div>
  </Teleport>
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
.catalog-push { z-index: 80; }
.catalog-push-sheet {
  display: flex; flex-direction: column; overflow: hidden;
  color: var(--ink); background: var(--color-surface);
}
.push-lead { margin: 0 0 8px; color: var(--ink-2); font-size: var(--text-body); overflow-wrap: anywhere; }
.push-lead strong { color: var(--ink); }
.push-list { overflow: auto; min-height: 0; flex: 1 1 auto; }
.push-check { width: 100%; min-height: 44px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.push-check :deep([data-slot="container"]) { min-width: 44px; min-height: 44px; }
.push-check :deep([data-slot="label"]) {
  min-height: 44px; display: flex; flex-direction: column; justify-content: center; gap: 2px;
  white-space: normal; overflow-wrap: anywhere; font-weight: 500;
}
.push-place { color: var(--ink); font-weight: 700; }
.push-line { color: var(--ink-2); font-size: 14px; font-weight: 500; }
.push-prices { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; color: var(--ink); font-weight: 700; }
.push-arrow { color: var(--ink-3); flex: 0 0 auto; }
.push-actions {
  display: grid; gap: 8px; flex: 0 0 auto; padding-top: 12px;
  background: var(--color-surface);
}
.push-btn { min-height: 44px; white-space: normal; text-align: center; }
</style>
