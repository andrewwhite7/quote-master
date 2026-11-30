<script setup lang="ts">
import type { CatalogItem, QuoteOption } from '~/utils/types'
import { money, optionTotal, margin, uid } from '~/utils/helpers'

const props = defineProps<{ option: QuoteOption, index: number, count: number }>()
const emit = defineEmits<{ remove: [], duplicate: [], move: [dir: -1 | 1] }>()
const { state } = useStore()
const o = props.option

const picking = ref(false)
const total = computed(() => optionTotal(o))
const gm = computed(() => margin(o))

function addItem(c: CatalogItem | null) {
  picking.value = false
  o.items.push(c
    ? { id: uid(), name: c.name, description: c.description, qty: 1, price: c.price, cost: c.cost }
    : { id: uid(), name: '', qty: 1, price: 0 })
}

const featureEls = ref<HTMLInputElement[]>([])
async function addFeature(after = o.features.length - 1) {
  o.features.splice(after + 1, 0, '')
  await nextTick()
  featureEls.value[after + 1]?.focus()
}
function featureBackspace(i: number, e: KeyboardEvent) {
  if (o.features[i] === '' && o.features.length > 0) {
    e.preventDefault()
    o.features.splice(i, 1)
    nextTick(() => featureEls.value[Math.max(0, i - 1)]?.focus())
  }
}
function toggleBadge() {
  o.badge = o.badge ? '' : 'Most popular'
}
const num = (v: string) => (v === '' || v === '-' ? 0 : Number(v))
</script>

<template>
  <div class="card opt-ed">
    <div class="row head">
      <input v-model="o.tier" class="input bare tier" placeholder="Tier">
      <button class="badge-btn" :class="{ on: !!o.badge }" title="Most popular ribbon" @click="toggleBadge">★ {{ o.badge || 'Ribbon' }}</button>
      <span class="spacer" />
      <button class="btn ghost sm icon" :disabled="index === 0" title="Move left" @click="emit('move', -1)">‹</button>
      <button class="btn ghost sm icon" :disabled="index === count - 1" title="Move right" @click="emit('move', 1)">›</button>
      <button class="btn ghost sm" title="Duplicate" @click="emit('duplicate')">Copy</button>
      <button class="btn ghost sm danger" title="Remove option" @click="emit('remove')">✕</button>
    </div>

    <input v-model="o.name" class="input bare name" placeholder="Option name">
    <input v-model="o.tagline" class="input bare tagline" placeholder="One-line pitch (optional)">

    <div class="lbl">Line items</div>
    <div v-for="(it, i) in o.items" :key="it.id" class="item">
      <input v-model="it.name" class="input iname" placeholder="Item">
      <input :value="it.qty" class="input qty tabular" inputmode="decimal" aria-label="Qty" @input="it.qty = num(($event.target as HTMLInputElement).value)">
      <div class="money-in">
        <span>$</span>
        <input :value="it.price" class="input tabular" inputmode="decimal" aria-label="Price" @input="it.price = num(($event.target as HTMLInputElement).value)">
      </div>
      <div v-if="state.settings.showMargins" class="money-in cost" title="Your cost (never shown to customer)">
        <span>c</span>
        <input :value="it.cost ?? ''" class="input tabular" inputmode="decimal" aria-label="Cost" placeholder="cost" @input="it.cost = num(($event.target as HTMLInputElement).value)">
      </div>
      <button class="btn ghost sm icon danger" aria-label="Remove item" @click="o.items.splice(i, 1)">✕</button>
    </div>
    <div class="row">
      <button class="btn sm" @click="picking = true">+ Item</button>
      <span class="spacer" />
      <span v-if="state.settings.showMargins && gm !== null" class="gm" :class="{ low: gm < 50 }">{{ gm.toFixed(0) }}% GM</span>
      <strong class="tabular total">{{ money(total) }}</strong>
    </div>

    <div class="lbl">What the customer sees</div>
    <div v-for="(f, i) in o.features" :key="i" class="feat">
      <span class="dot">✓</span>
      <input
        :ref="(el) => { if (el) featureEls[i] = el as HTMLInputElement }"
        v-model="o.features[i]" class="input bare" placeholder="Bullet point"
        @keydown.enter.prevent="addFeature(i)" @keydown.backspace="featureBackspace(i, $event)"
      >
    </div>
    <button class="btn ghost sm" style="padding-left:4px" @click="addFeature()">+ Bullet</button>

    <CatalogPicker v-if="picking" @pick="addItem" @close="picking = false" />
  </div>
</template>

<style scoped>
.opt-ed { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 6px; }
.head { gap: 4px; }
.tier { width: 96px; font-size: 12px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--blue); min-height: 32px; }
.badge-btn { border: 1px dashed var(--line); background: none; border-radius: 999px; font-size: 12px; font-weight: 700; padding: 4px 10px; color: var(--ink-3); }
.badge-btn.on { background: #fff4e0; border: 1px solid var(--gold); color: #8a5a00; }
.name { font-size: 20px; font-weight: 800; }
.tagline { font-size: 15px; color: var(--ink-2); }
.lbl { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); margin: 10px 2px 2px; }
.item { display: flex; gap: 6px; align-items: center; }
.iname { flex: 1; min-width: 0; }
.qty { width: 48px; text-align: center; padding: 9px 4px; }
.money-in { position: relative; width: 92px; }
.money-in span { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: var(--ink-3); font-size: 14px; pointer-events: none; }
.money-in .input { padding-left: 20px; text-align: right; }
.money-in.cost { width: 84px; }
.money-in.cost .input { background: #fafbfc; color: var(--ink-3); }
.total { font-size: 20px; color: var(--navy); }
.gm { font-size: 13px; font-weight: 700; color: var(--green); background: #e3f6ee; padding: 3px 8px; border-radius: 999px; }
.gm.low { color: #8a5a00; background: #fff4e0; }
.feat { display: flex; align-items: center; gap: 6px; }
.dot { color: var(--green); font-weight: 900; width: 16px; text-align: center; }
@media (max-width: 480px) {
  .item { flex-wrap: wrap; }
  .iname { flex-basis: 100%; }
  .money-in { flex: 1; }
}
</style>
