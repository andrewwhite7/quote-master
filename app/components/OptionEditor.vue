<script setup lang="ts">
import type { CatalogItem, LineItem, QuoteOption } from '~/utils/types'
import { money, optionTotal, margin, uid, lineFromCatalog } from '~/utils/helpers'

const props = defineProps<{ option: QuoteOption, index: number, count: number, startOpen?: boolean }>()
// 'highlight' lets the parent clear the ribbon on every other option: only one
// option can be the recommendation.
const emit = defineEmits<{ remove: [], duplicate: [], move: [dir: -1 | 1], highlight: [] }>()
const { state } = useStore()
const { can, session } = useSession()
// Always the live option object. If the quote is refreshed from the server,
// the parent passes the new object and edits keep going to the right place.
const o = toRef(props, 'option')

const open = ref(!!props.startOpen)
const picking = ref(false)
const confirmingRemove = ref(false)
const total = computed(() => optionTotal(o.value))
const gm = computed(() => margin(o.value))

function addItem(c: CatalogItem | null, variantId?: string) {
  picking.value = false
  // Techs build from the pricebook at its prices; custom lines are office-only.
  if (!c && !can.manage) return
  const line = c ? lineFromCatalog(c, variantId) : { id: uid(), name: '', qty: 1, price: 0 }
  if (!can.manage) line.addedBy = session.member!.userId
  o.value.items.push(line)
  if (c?.warranty && !o.value.warranty) o.value.warranty = c.warranty
}

const featureEls = ref<HTMLInputElement[]>([])
async function addFeature(after = o.value.features.length - 1) {
  o.value.features.splice(after + 1, 0, '')
  await nextTick()
  featureEls.value[after + 1]?.focus()
}
function featureBackspace(i: number, e: KeyboardEvent) {
  if (o.value.features[i] === '') {
    e.preventDefault()
    o.value.features.splice(i, 1)
    nextTick(() => featureEls.value[Math.max(0, i - 1)]?.focus())
  }
}
function toggleRecommend(on: boolean) {
  o.value.badge = on ? 'Most popular' : ''
  if (on) emit('highlight')
}

/** Structured warranty terms sold with this option (what the register records). */
const TERM_CHOICES = [['', 'Not stated'], ['0', 'No warranty'], ['12', '1 year'], ['24', '2 years'], ['36', '3 years'], ['60', '5 years'], ['120', '10 years'], ['lifetime', 'Lifetime']] as const
const TERM_FAMILIES = [['springs', 'Springs'], ['rollers', 'Rollers'], ['parts', 'Other parts']] as const
const termOf = (fam: 'springs' | 'rollers' | 'parts') => {
  const v = o.value.warrantyTerms?.[fam]
  return v === undefined ? '' : v === null ? 'lifetime' : String(v)
}
const setTerm = (fam: 'springs' | 'rollers' | 'parts', v: string) => {
  const terms = { ...(o.value.warrantyTerms ?? {}) }
  if (v === '') delete terms[fam]
  else terms[fam] = v === 'lifetime' ? null : Number(v)
  o.value.warrantyTerms = Object.keys(terms).length ? terms : undefined
}
function removeOption() {
  confirmingRemove.value = true
}
function confirmRemove() {
  confirmingRemove.value = false
  emit('remove')
}
const num = (v: string) => (v === '' || v === '-' ? 0 : Number(v))
// Techs: whole quantities, and never below what the office put on the quote.
const officeQty = new Map(o.value.items.map((i) => [i.id, i.qty]))
const qtyFloor = (it: LineItem) => can.reduce(it) ? 1 : (officeQty.get(it.id) ?? (officeQty.set(it.id, it.qty), it.qty))
function onQty(it: LineItem, e: Event, done: boolean) {
  const el = e.target as HTMLInputElement
  const v = num(el.value)
  if (can.manage) { it.qty = v; return }
  const floor = qtyFloor(it)
  if (!done) { if (Number.isInteger(v) && v >= floor) it.qty = v; return }
  it.qty = Math.max(floor, Math.ceil(v) || floor)
  el.value = String(it.qty)
}
</script>

<template>
  <div class="card opt-ed" :class="{ open, pop: !!o.badge }">
    <button class="summary" @click="open = !open">
      <span class="num">{{ index + 1 }}</span>
      <span class="grow">
        <span class="tier">{{ o.tier || 'Option' }}<span v-if="o.badge" class="ribbon">★ {{ o.badge }}</span></span>
        <strong class="ellipsis" style="display:block">{{ o.name || 'Untitled option' }}</strong>
        <span v-if="o.warranty" class="w ellipsis">🛡 {{ o.warranty }}</span>
      </span>
      <span v-if="can.manage && state.settings.showMargins && gm !== null" class="gm" :class="{ low: gm < 50 }">{{ gm.toFixed(0) }}%</span>
      <strong class="tabular total">{{ money(total) }}</strong>
      <span class="chev" :class="{ flip: open }">⌄</span>
    </button>

    <div v-if="open" class="body">
      <div class="grid2">
        <label class="field"><span>Tier label</span><input v-model="o.tier" class="input" placeholder="e.g. Good, Better, Best"></label>
        <label class="field"><span>Option name</span><input v-model="o.name" class="input" placeholder="e.g. Protect"></label>
      </div>
      <label class="field"><span>One-line pitch</span><input v-model="o.tagline" class="input" placeholder="Why someone picks this one"></label>
      <label class="field"><span>Warranty · shown as a badge under the price</span><input v-model="o.warranty" class="input" placeholder="e.g. 5-year spring warranty"></label>
      <template v-if="can.manage">
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <label v-for="[fam, label] in TERM_FAMILIES" :key="fam" class="field"><span>{{ label }} term</span>
            <select class="input" :value="termOf(fam)" @change="setTerm(fam, ($event.target as HTMLSelectElement).value)">
              <option v-for="[v, l] in TERM_CHOICES" :key="v" :value="v">{{ l }}</option>
            </select>
          </label>
        </div>
        <div class="muted" style="font-size:12px;margin-top:-6px">Register terms for this option. “Not stated” falls back to each part's own pricebook term — and records no coverage when a part has none.</div>
      </template>
      <label class="toggle">
        <input type="checkbox" :checked="!!o.badge" @change="toggleRecommend(($event.target as HTMLInputElement).checked)">
        Recommend this option (only one per quote)
      </label>
      <label v-if="o.badge" class="field"><span>Ribbon text</span><input v-model="o.badge" class="input"></label>

      <div class="lbl">Line items</div>
      <div class="items">
        <div v-for="(it, i) in o.items" :key="it.id" class="item">
          <input v-model="it.name" class="input iname" aria-label="Item name" placeholder="e.g. High-Cycle Springs - Pair">
          <div class="nums">
            <label class="mini"><span>Qty</span><input :value="it.qty" class="input qty tabular" :inputmode="can.manage ? 'decimal' : 'numeric'" @input="onQty(it, $event, false)" @change="onQty(it, $event, true)"></label>
            <label v-if="can.manage" class="mini"><span>Price</span><div class="money-in"><span>$</span><input :value="it.price" class="input" inputmode="decimal" @input="it.price = num(($event.target as HTMLInputElement).value)"></div></label>
            <div v-else class="mini"><span>Price</span><div class="price-ro tabular" data-testid="locked-price">{{ money(it.price) }}</div></div>
            <label v-if="can.manage && state.settings.showMargins" class="mini cost"><span>Cost</span><div class="money-in"><span>$</span><input :value="it.cost ?? ''" class="input" inputmode="decimal" @input="it.cost = num(($event.target as HTMLInputElement).value)"></div></label>
            <button v-if="can.reduce(it)" class="btn ghost icon danger" aria-label="Remove item" @click="o.items.splice(i, 1)">✕</button>
          </div>
        </div>
        <button class="btn soft block" @click="picking = true">+ Add line item</button>
      </div>

      <div class="lbl">What the customer reads <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:500">· Enter adds a line</span></div>
      <div class="feats">
        <div v-for="(f, i) in o.features" :key="i" class="feat">
          <span class="dot">✓</span>
          <input
            :ref="(el) => { if (el) featureEls[i] = el as HTMLInputElement }"
            v-model="o.features[i]" class="input bare" aria-label="Feature bullet" placeholder="e.g. Full safety inspection"
            @keydown.enter.prevent="addFeature(i)" @keydown.backspace="featureBackspace(i, $event)"
          >
        </div>
        <button class="btn ghost sm" style="justify-content:flex-start" @click="addFeature()">+ Add bullet</button>
      </div>

      <div class="actions">
        <button class="btn sm" :disabled="index === 0" @click="emit('move', -1)">↑ Move up</button>
        <button class="btn sm" :disabled="index === count - 1" @click="emit('move', 1)">↓ Down</button>
        <button class="btn sm" @click="emit('duplicate')">Duplicate</button>
        <span class="spacer" />
        <button v-if="can.reduce(o)" class="btn sm danger" @click="removeOption">Remove</button>
      </div>
    </div>

    <CatalogPicker v-if="picking" :allow-custom="can.manage" @pick="addItem" @close="picking = false" />
    <div v-if="confirmingRemove" class="sheet-backdrop" @click.self="confirmingRemove = false">
      <div class="sheet" role="alertdialog" aria-labelledby="remove-option-h">
        <div class="grab" />
        <h2 id="remove-option-h">Remove this option?</h2>
        <p>“{{ o.name || 'Untitled option' }}” and its line items will be removed from this quote.</p>
        <button type="button" class="btn danger block" style="min-height:54px" @click="confirmRemove">Remove option</button>
        <button type="button" class="btn block" style="margin-top:8px" @click="confirmingRemove = false">Keep option</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.opt-ed { overflow: hidden; transition: box-shadow .2s; }
.opt-ed.open { box-shadow: var(--qm-shadow); }
.opt-ed.pop { border-color: var(--color-warning-outline); }
.summary { width: 100%; display: flex; align-items: center; gap: 12px; padding: 12px 14px; min-height: 64px; background: none; border: 0; text-align: left; }
.num { flex: 0 0 30px; height: 30px; border-radius: 9px; background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-weight: 800; font-size: var(--text-md); }
.pop .num { background: var(--gold-soft); color: var(--gold-ink); }
.grow { flex: 1; min-width: 0; }
.tier { font-size: var(--qm-text-xs); font-weight: 800; letter-spacing: .09em; text-transform: uppercase; color: var(--blue); display: flex; gap: 8px; align-items: center; }
.ribbon { color: var(--gold-ink); background: var(--gold-soft); padding: 1px 7px; border-radius: var(--radius-full); letter-spacing: .04em; }
.total { font-size: var(--qm-text-lg); color: var(--navy); }
.w { display: block; font-size: var(--qm-text-sm); font-weight: 600; color: var(--color-success); margin-top: 2px; }
.gm { font-size: var(--qm-text-xs); font-weight: 700; color: var(--green); background: var(--green-soft); padding: 3px 8px; border-radius: var(--radius-full); }
.gm.low { color: var(--gold-ink); background: var(--gold-soft); }
.chev { color: var(--ink-3); font-size: var(--qm-text-xl); transition: transform .2s; }
.chev.flip { transform: rotate(180deg); }

.body { padding: 4px 14px 14px; border-top: 1px solid var(--line-2); display: grid; gap: 12px; }
.lbl { font-size: var(--qm-text-xs); font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); margin: 8px 2px -4px; }
.items { display: grid; gap: 10px; }
.item { display: grid; gap: 8px; padding: 10px; background: var(--bg); border-radius: var(--qm-radius-md); }
.item .input { background: var(--color-surface); }
.nums { display: flex; gap: 8px; align-items: flex-end; }
.mini { display: grid; gap: 3px; flex: 1; min-width: 0; }
.mini > span { font-size: var(--qm-text-xs); font-weight: 700; color: var(--ink-3); text-transform: uppercase; letter-spacing: .05em; padding-left: 2px; }
.mini:first-child { flex: 0 0 64px; }
.qty { text-align: center; padding: 10px 4px; }
.cost .input { color: var(--ink-2); }
.price-ro { min-height: 44px; display: flex; align-items: center; padding: 0 12px; border-radius: var(--qm-radius-md); background: var(--color-surface-variant); color: var(--color-on-surface-variant); font-weight: 700; }
.feats { display: grid; gap: 2px; }
.feat { display: flex; align-items: center; gap: 6px; }
.dot { color: var(--green); font-weight: 900; width: 18px; text-align: center; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 6px; border-top: 1px solid var(--line-2); }
@media (min-width: 700px) {
  .item { grid-template-columns: 1fr auto; align-items: end; }
  .nums { width: 330px; }
}
</style>
