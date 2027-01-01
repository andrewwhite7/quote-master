<script setup lang="ts">
// The component rows of the warranty editor (record detail + manual
// create): what was installed, and how long it's covered. Field-first:
// category and coverage are pickers, the term is a number — typing is only
// for the label.
import type { WarrantyComponentCategory } from '~/utils/types'
import { expiryFor, termLabel, WARRANTY_CATEGORY_LABEL, type WarrantyComponentDraft } from '~/utils/warranty'
import { uid } from '~/utils/helpers'

const props = defineProps<{ modelValue: WarrantyComponentDraft[], startDate: string }>()
const { garage } = useTrade()
const emit = defineEmits<{ 'update:modelValue': [rows: WarrantyComponentDraft[]] }>()

const categories = Object.keys(WARRANTY_CATEGORY_LABEL) as WarrantyComponentCategory[]
const modes = [
  { id: 'months', label: 'Set term' },
  { id: 'lifetime', label: 'Lifetime' },
  { id: 'none', label: 'No warranty' },
  { id: 'manufacturer', label: 'Manufacturer' },
] as const

function patch(i: number, p: Partial<WarrantyComponentDraft>) {
  const next = props.modelValue.map((r, j) => (j === i ? { ...r, ...p } : r))
  emit('update:modelValue', next)
}
function add() {
  emit('update:modelValue', [...props.modelValue, {
    key: uid(), category: 'other' as WarrantyComponentCategory, label: '', mode: 'months' as const, months: 24, superseded: false,
  }])
}
function remove(i: number) {
  emit('update:modelValue', props.modelValue.filter((_, j) => j !== i))
}
const preview = (r: WarrantyComponentDraft) => {
  if (r.mode === 'none') return 'No warranty'
  if (r.mode === 'manufacturer') return 'Manufacturer warranty'
  if (r.mode === 'lifetime') return 'Lifetime'
  const months = Math.round(Number(r.months))
  if (!Number.isInteger(months) || months <= 0) return 'Enter a positive term'
  const exp = props.startDate ? expiryFor(props.startDate, months) : ''
  return `${termLabel(months)}${exp ? ` · to ${exp}` : ''}`
}
</script>

<template>
  <div style="display:grid;gap:12px">
    <div v-for="(r, i) in modelValue" :key="r.key" class="card pad" style="display:grid;gap:10px">
      <div class="grid2">
        <label class="field"><span>Part</span><input :value="r.label" class="input" :placeholder="garage ? 'e.g. Springs (pair)' : 'e.g. Parts'" @input="patch(i, { label: ($event.target as HTMLInputElement).value })"></label>
        <label class="field"><span>Category</span>
          <select :value="r.category" class="input" @change="patch(i, { category: ($event.target as HTMLSelectElement).value as WarrantyComponentCategory })">
            <option v-for="cat in categories" :key="cat" :value="cat">{{ WARRANTY_CATEGORY_LABEL[cat] }}</option>
          </select>
        </label>
        <label class="field"><span>Coverage type</span>
          <select :value="r.mode" class="input" @change="patch(i, { mode: ($event.target as HTMLSelectElement).value as WarrantyComponentDraft['mode'] })">
            <option v-for="m in modes" :key="m.id" :value="m.id">{{ m.label }}</option>
          </select>
        </label>
        <label v-if="r.mode === 'months'" class="field"><span>Term (months)</span><input :value="r.months" class="input" type="text" inputmode="numeric" @input="patch(i, { months: ($event.target as HTMLInputElement).value === '' ? Number.NaN : Number(($event.target as HTMLInputElement).value) })"></label>
        <div v-else class="field"><span>Term</span><div class="input" style="display:flex;align-items:center">{{ preview(r) }}</div></div>
      </div>
      <div class="row" style="gap:14px;flex-wrap:wrap">
        <span class="muted" style="font-size:13px">{{ preview(r) }}</span>
        <span class="spacer" />
        <label class="toggle" style="font-size:14px"><input type="checkbox" :checked="r.superseded" @change="patch(i, { superseded: ($event.target as HTMLInputElement).checked })">Replaced by a later job</label>
        <button class="btn ghost sm" style="color:var(--red)" @click="remove(i)">Remove</button>
      </div>
    </div>
    <button class="btn soft block" @click="add">+ Add a part</button>
  </div>
</template>
