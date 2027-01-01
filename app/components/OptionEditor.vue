<script setup lang="ts">
import type { FinancingPreviewTerms } from '~/utils/financing'
import type { CatalogItem, LineItem, QuoteOption } from '~/utils/types'
import { money, optionTotal, itemsTotal, margin, uid, lineFromCatalog } from '~/utils/helpers'
import { costNum } from '~/utils/grossProfit'
import { restoreLine } from '~/utils/lineUndo'
import { amountProblem } from '~/utils/quoteValidation'
import { visibleFeatures } from '~/utils/features'
import { bulletSuggestions } from '~/utils/bulletSuggestions'
import { addonChips, nextOptionName, isDuplicateChipTap, type AddonChip, type LastChipAdd } from '~/utils/quickAddons'

const props = defineProps<{ option: QuoteOption, index: number, count: number, startOpen?: boolean, financing?: FinancingPreviewTerms }>()
// 'highlight' lets the parent clear the ribbon on every other option: only one
// option can be the recommendation.
const emit = defineEmits<{ remove: [], duplicate: [], move: [dir: -1 | 1], highlight: [] }>()
const { state } = useStore()
const { can, session } = useSession()
const { catalogForTrade, copy } = useTrade()
// Always the live option object. If the quote is refreshed from the server,
// the parent passes the new object and edits keep going to the right place.
const o = toRef(props, 'option')

const open = ref(!!props.startOpen)
const picking = ref(false)
const confirmingRemove = ref(false)
const total = computed(() => optionTotal(o.value))
const gm = computed(() => margin(o.value))

// The option name follows its line items until someone types their own.
function syncName(before: LineItem[]) {
  o.value.name = nextOptionName(o.value.name, before, o.value.items, state.catalog)
}
const chips = computed(() => addonChips(catalogForTrade(state.catalog)))
// A chip tap adds one line. A second tap on the same chip within a second is a
// double tap and adds nothing. The chip shows a check for a moment either way.
let lastChip: LastChipAdd | null = null
const justAdded = ref<string | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(flashTimer))
const quickRow = ref<HTMLElement | null>(null)
const announce = ref('')
function tapChip(ch: AddonChip) {
  const now = Date.now()
  if (!isDuplicateChipTap(lastChip, ch.key, now)) {
    lastChip = { key: ch.key, at: now }
    // The new line lands above the chips. Keep the row where the finger is by
    // scrolling the page by however far it moved, so repeat taps hit the same chip.
    const top = quickRow.value?.getBoundingClientRect().top
    const added = addItem(ch.item, ch.variantId)
    announce.value = added ? `Added ${ch.label}` : ''
    if (added && top !== undefined) {
      nextTick(() => {
        const moved = (quickRow.value?.getBoundingClientRect().top ?? top) - top
        if (moved) window.scrollBy(0, moved)
      })
    }
  }
  justAdded.value = ch.key
  clearTimeout(flashTimer)
  flashTimer = setTimeout(() => { justAdded.value = null }, 900)
}

function addItem(c: CatalogItem | null, variantId?: string): boolean {
  picking.value = false
  // Techs build from the pricebook at its prices; custom lines are office-only.
  if (!c && !can.manage) return false
  const line = c ? lineFromCatalog(c, variantId) : { id: uid(), name: '', qty: 1, price: 0 }
  if (!can.manage) line.addedBy = session.member!.userId
  const before = [...o.value.items]
  o.value.items.push(line)
  syncName(before)
  if (c?.warranty && !o.value.warranty) o.value.warranty = c.warranty
  return true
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
    removeFeature(i)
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
// Removing a line shows a "<name> removed" toast with an Undo button (10s) and
// Undo puts it back in the same spot with every field intact.
// The Undo only works while this editor is open, so the toast goes when the
// editor does (leaving the quote), and the pending undo is dropped with it.
const appToast = useAppToast()
let undoToast: string | number | undefined
onBeforeUnmount(() => { appToast.dismiss(undoToast); undoToast = undefined })
function removeItem(i: number) {
  const before = [...o.value.items]
  const [gone] = o.value.items.splice(i, 1)
  if (!gone) return
  syncName(before)
  lastChip = null
  const saved: LineItem = JSON.parse(JSON.stringify(gone))
  undoToast = appToast.show(`${saved.name.trim() || 'Item'} removed`, {
    label: 'Undo',
    // Writes into the live, reactive option, so the store's normal save
    // watchers and the quote page's updatedAt stamp pick it up like any edit.
    run: () => {
      const prev = [...o.value.items]
      const ok = restoreLine(o.value.items, saved, i)
      if (ok) { syncName(prev); lastChip = null }
      return ok
    },
  })
}
function removeOption() {
  confirmingRemove.value = true
}
function confirmRemove() {
  confirmingRemove.value = false
  emit('remove')
}
// Tap, don't type: the usual tiers, and the warranties this company already
// uses in its templates and pricebook.
const TIERS = ['Good', 'Better', 'Best']
const warranties = computed(() => {
  const seen = new Set<string>()
  for (const t of state.templates) for (const x of t.options) if (x.warranty?.trim()) seen.add(x.warranty.trim())
  for (const c of state.catalog) if (c.warranty?.trim()) seen.add(c.warranty.trim())
  return [...seen].slice(0, 8)
})
const customTier = ref(!!o.value.tier && !TIERS.includes(o.value.tier))
const customWarranty = ref(!!o.value.warranty && !warranties.value.includes(o.value.warranty))
const num = (v: string) => (v === '' || v === '-' ? 0 : Number(v))
// The editor shows every bullet, and every row can be removed. A line
// visibleFeatures() will leave off the customer page (and the signed PDF)
// stays here with a note.
function hiddenFromCustomer(f: string) {
  if (!f.trim()) return false
  return !visibleFeatures({ warranty: o.value.warranty, features: [f] }).includes(f)
}
// Pills for bullets this company already uses, minus the ones on this option.
const bulletPills = computed(() => bulletSuggestions(o.value.features, state.quotes, state.templates))
const announceBullet = ref('')
function tapBullet(text: string) {
  // Fill a blank row if there is one, so no empty bullet is left behind.
  const blank = o.value.features.findIndex((f) => !f.trim())
  if (blank >= 0) o.value.features[blank] = text
  else o.value.features.push(text)
  announceBullet.value = `Added ${text}`
}
function removeFeature(i: number) {
  const text = o.value.features[i]
  if (text === undefined) return
  o.value.features.splice(i, 1)
  nextTick(() => featureEls.value[Math.max(0, i - 1)]?.focus())
  // A blank row is an empty slot. Only a bullet that had text can be undone.
  if (!text.trim()) return
  const saved = text
  let undone = false
  undoToast = appToast.show('Bullet removed', {
    label: 'Undo',
    run: () => {
      if (undone) return
      undone = true
      o.value.features.splice(Math.min(i, o.value.features.length), 0, saved)
    },
  }, 5_000)
}
// Techs: whole quantities, and never below what the office put on the quote.
const officeQty = new Map(o.value.items.map((i) => [i.id, i.qty]))
const qtyFloor = (it: LineItem) => can.reduce(it) ? 1 : (officeQty.get(it.id) ?? (officeQty.set(it.id, it.qty), it.qty))
/** The lowest quantity the − button goes to: 1, or a tech's floor on an office line. */
const qtyMin = (it: LineItem) => can.manage ? 1 : Math.max(1, qtyFloor(it))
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
        <span class="tier">{{ o.tier || 'Option' }}<span v-if="o.badge" class="ribbon"><UIcon name="i-lucide-star" class="size-3" />{{ o.badge }}</span></span>
        <strong class="ellipsis" style="display:block">{{ o.name || 'Untitled option' }}</strong>
        <span v-if="o.warranty" class="w ellipsis" :title="o.warranty"><UIcon name="i-lucide-shield-check" class="size-3.5 align-[-2px]" /> {{ o.warranty }}</span>
      </span>
      <span v-if="can.manage && state.settings.showMargins && gm !== null" class="gm" :class="{ low: gm < 50 }">{{ gm.toFixed(0) }}%</span>
      <span class="text-right">
        <strong class="tabular total">{{ money(total) }}</strong>
      </span>
      <UIcon name="i-lucide-chevron-down" class="chev size-5" :class="{ flip: open }" />
      <FinancingPreview class="fin-row" :total="total" :months="financing?.months" :apr="financing?.apr" :apr-max="financing?.aprMax" />
    </button>

    <div v-if="open" class="body">
      <div class="top">
        <div class="field">
          <label v-if="customTier" :for="`tier-${o.id}`">Tier label</label>
          <span v-else class="field-label">Tier label</span>
          <div v-if="!customTier" class="chips" role="group" aria-label="Tier">
            <button v-for="t in TIERS" :key="t" type="button" class="chip-btn" :aria-pressed="o.tier === t" @click="o.tier = t">{{ t }}</button>
            <button type="button" class="chip-btn" :aria-pressed="!!o.tier && !TIERS.includes(o.tier)" @click="customTier = true">Custom…<template v-if="o.tier && !TIERS.includes(o.tier)"> · {{ o.tier }}</template></button>
          </div>
          <div v-else class="custom-value">
            <input :id="`tier-${o.id}`" v-model="o.tier" class="input" placeholder="or type your own">
            <UButton type="button" color="neutral" variant="outline" class="preset-btn" @click="customTier = false">Back</UButton>
          </div>
        </div>
        <label class="field"><span>Option name</span><input v-model="o.name" class="input" placeholder="e.g. Protect"></label>
      </div>
      <label class="field"><span>One-line pitch</span><input v-model="o.tagline" class="input" placeholder="Why someone picks this one"></label>
      <div class="field">
        <label v-if="customWarranty" :for="`warranty-${o.id}`">Warranty · shown as a badge under the price</label>
        <span v-else class="field-label">Warranty · shown as a badge under the price</span>
        <div v-if="!customWarranty" class="chips" role="group" aria-label="Warranty">
          <button v-for="w in warranties" :key="w" type="button" class="chip-btn" :aria-pressed="o.warranty === w" @click="o.warranty = w"><UIcon name="i-lucide-shield-check" class="size-4" /><span class="chip-txt">{{ w }}</span></button>
          <button type="button" class="chip-btn" :aria-pressed="!!o.warranty && !warranties.includes(o.warranty)" @click="customWarranty = true">Custom…<template v-if="o.warranty && !warranties.includes(o.warranty)"> · {{ o.warranty }}</template></button>
        </div>
        <div v-else class="custom-value">
          <input :id="`warranty-${o.id}`" v-model="o.warranty" class="input" :placeholder="copy.warrantyPlaceholder">
          <UButton type="button" color="neutral" variant="outline" class="preset-btn" @click="customWarranty = false">Back</UButton>
        </div>
      </div>
      <template v-if="can.manage">
        <div class="terms">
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
          <div class="name-row">
            <input v-model="it.name" class="input iname" aria-label="Item name" placeholder="e.g. High-Cycle Springs - Pair">
            <UButton v-if="can.reduce(it)" color="error" variant="ghost" size="lg" icon="i-lucide-x" class="rm min-h-11 min-w-11" aria-label="Remove item" @click="removeItem(i)" />
          </div>
          <div class="nums">
            <div class="stepper-qty" role="group" aria-label="Quantity">
              <button type="button" class="step-btn" aria-label="Decrease quantity" :disabled="it.qty - 1 < qtyMin(it)" @click="it.qty = Math.max(qtyMin(it), Math.ceil(it.qty) - 1)"><UIcon name="i-lucide-minus" class="size-4" /></button>
              <input :value="it.qty" class="input qty tabular" aria-label="Quantity" :inputmode="can.manage ? 'decimal' : 'numeric'" @input="onQty(it, $event, false)" @change="onQty(it, $event, true)">
              <button type="button" class="step-btn" aria-label="Increase quantity" @click="it.qty = Math.floor(it.qty) + 1"><UIcon name="i-lucide-plus" class="size-4" /></button>
            </div>
            <label v-if="can.manage" class="mini"><span>Price</span><div class="money-in"><span>$</span><input :value="it.price" class="input" inputmode="decimal" :aria-invalid="amountProblem(it.price) ? 'true' : undefined" @input="it.price = num(($event.target as HTMLInputElement).value)"></div></label>
            <p v-if="can.manage && amountProblem(it.price)" class="price-problem" role="alert">{{ amountProblem(it.price) }}</p>
            <div v-else class="mini"><span>Price</span><div class="price-ro tabular" data-testid="locked-price">{{ money(it.price) }}</div></div>
            <label v-if="can.manage" class="mini cost"><span>Unit cost</span><div class="money-in"><span>$</span><input :value="it.cost ?? ''" class="input" inputmode="decimal" aria-label="Unit cost" @input="it.cost = costNum(($event.target as HTMLInputElement).value)"></div></label>
            <div v-if="it.qty > 1 || it.discount" class="line-total tabular" data-testid="line-total" :aria-label="`Line total ${money(itemsTotal([it]))}`">{{ money(itemsTotal([it])) }}</div>
          </div>
          <LineDiscountEditor v-if="can.manage" :line="it" />
        </div>
        <div v-if="chips.length" class="quick">
          <span :id="`quick-${o.id}`" class="quick-lbl">Quick add</span>
          <div ref="quickRow" class="chips quick-row" role="group" :aria-labelledby="`quick-${o.id}`">
            <button v-for="ch in chips" :key="ch.key" type="button" class="chip-btn" :class="{ added: justAdded === ch.key }" data-testid="addon-chip" @click="tapChip(ch)"><UIcon :name="justAdded === ch.key ? 'i-lucide-check' : ch.warranty ? 'i-lucide-shield-check' : 'i-lucide-plus'" class="size-4" />{{ ch.label }}</button>
          </div>
          <span class="sr-only" role="status" aria-live="polite">{{ announce }}</span>
        </div>
        <UButton block size="lg" class="min-h-11 add-line" color="primary" variant="soft" icon="i-lucide-plus" @click="picking = true">Add line item</UButton>
      </div>

      <div class="lbl">What the customer reads <span class="muted" style="font-weight:500;font-size:var(--qm-text-sm)">· Enter adds a line</span></div>
      <div class="feats">
        <div v-for="(f, i) in o.features" :key="i" class="feat-row">
          <div class="feat">
            <UIcon name="i-lucide-check" class="dot size-4" />
            <input
              :ref="(el) => { if (el) featureEls[i] = el as HTMLInputElement }"
              v-model="o.features[i]" class="input bare" aria-label="Feature bullet" placeholder="e.g. Full safety inspection"
              @keydown.enter.prevent="addFeature(i)" @keydown.backspace="featureBackspace(i, $event)"
            >
            <button type="button" class="feat-x" aria-label="Remove bullet" @click="removeFeature(i)">
              <UIcon name="i-lucide-x" class="size-4" />
            </button>
          </div>
          <p v-if="hiddenFromCustomer(f)" class="feat-note muted">Hidden from customer: the warranty badge shows the term</p>
        </div>
        <UButton color="primary" variant="ghost" size="lg" icon="i-lucide-plus" class="self-start min-h-11" @click="addFeature()">Add bullet</UButton>
        <div v-if="bulletPills.length" class="quick">
          <span :id="`bullets-${o.id}`" class="quick-lbl">Quick add</span>
          <div class="chips quick-row" role="group" :aria-labelledby="`bullets-${o.id}`">
            <button v-for="b in bulletPills" :key="b" type="button" class="chip-btn" data-testid="bullet-chip" @click="tapBullet(b)"><UIcon name="i-lucide-plus" class="size-4" />{{ b }}</button>
          </div>
          <span class="sr-only" role="status" aria-live="polite">{{ announceBullet }}</span>
        </div>
      </div>

      <div class="actions">
        <UButton color="neutral" variant="outline" size="lg" icon="i-lucide-arrow-up" :disabled="index === 0" @click="emit('move', -1)">Move up</UButton>
        <UButton color="neutral" variant="outline" size="lg" icon="i-lucide-arrow-down" :disabled="index === count - 1" @click="emit('move', 1)">Down</UButton>
        <UButton color="neutral" variant="outline" size="lg" icon="i-lucide-copy" @click="emit('duplicate')">Duplicate</UButton>
        <span class="spacer" />
        <UButton v-if="can.reduce(o)" color="error" variant="soft" size="lg" icon="i-lucide-trash-2" @click="removeOption">Remove</UButton>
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
.opt-ed.open { grid-column: 1 / -1; overflow: visible; box-shadow: var(--qm-shadow); }
.opt-ed.pop { border-color: var(--color-warning-outline); }
.summary { width: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 14px; min-height: 64px; background: none; border: 0; text-align: left; }
.num { flex: 0 0 30px; height: 30px; border-radius: 9px; background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-weight: 800; font-size: var(--text-md); }
.pop .num { background: var(--gold-soft); color: var(--gold-ink); }
.grow { flex: 1; min-width: 0; }
.tier { font-size: var(--qm-text-xs); font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--ui-primary); display: flex; gap: 8px; align-items: center; }
.ribbon { display: inline-flex; align-items: center; gap: 3px; color: var(--gold-ink); background: var(--gold-soft); padding: 1px 8px; border-radius: var(--radius-full); letter-spacing: 0; text-transform: none; }
.total { font-size: var(--qm-text-lg); color: var(--ink); white-space: nowrap; }
.w { display: block; font-size: var(--qm-text-sm); font-weight: 500; color: var(--ink-3); margin-top: 2px; }
.w :deep(svg) { color: var(--color-success); }
/* Wraps instead of truncating, so a long warranty stays readable at 375px. */
.summary .w.ellipsis { white-space: normal; overflow-wrap: anywhere; }
.tier { flex-wrap: wrap; overflow-wrap: anywhere; }
.summary .ellipsis { white-space: normal; overflow-wrap: anywhere; }
.ribbon { max-width: 100%; white-space: nowrap; }
.fin-row { flex: 1 0 100%; min-width: 0; color: var(--ink-2); }
.gm { font-size: var(--qm-text-xs); font-weight: 700; color: var(--green); background: var(--green-soft); padding: 3px 8px; border-radius: var(--radius-full); }
.gm.low { color: var(--gold-ink); background: var(--gold-soft); }
.chev { color: var(--ink-3); transition: transform .2s; flex: 0 0 auto; }
.chev.flip { transform: rotate(180deg); }

.body { padding: 4px 14px 14px; border-top: 1px solid var(--line-2); display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.body > *, .top > *, .item > * { min-width: 0; }
.body .input { min-width: 0; }
/* Tier and name sit side by side only when each gets a real column. */
.top { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 12px; }
.lbl { font-size: var(--text-body); font-weight: 600; color: var(--ink); margin: 8px 2px -4px; }
.field > label { font-weight: 600; font-size: var(--text-md); color: var(--ink-2); }
.custom-value { display: flex; align-items: start; gap: 8px; }
.preset-btn { min-height: 48px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip-btn {
  display: inline-flex; align-items: center; gap: 6px; min-height: 44px; max-width: 100%; padding: 8px 14px; text-align: left; white-space: normal; overflow-wrap: anywhere; border-radius: var(--radius-full);
  border: 1px solid var(--line); background: var(--color-surface); color: var(--ink); font: inherit; font-size: var(--text-md); font-weight: 600; line-height: 1.3;
}
.quick { display: grid; gap: 4px; min-width: 0; }
.quick-lbl { font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2); padding-left: 2px; }
/* Phone: one scrolling row, so the chips never push the editor down (#120/#122).
 * Hide the native scrollbar; a trailing fade marks overflow without clipping the page. */
.quick-row {
  flex-wrap: nowrap; overflow-x: auto; max-width: 100%; min-width: 0; padding-bottom: 2px;
  -webkit-overflow-scrolling: touch; scrollbar-width: none; overscroll-behavior-x: contain;
}
.quick-row::-webkit-scrollbar { display: none; }
@media (max-width: 767px) {
  .quick-row {
    mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 28px), transparent 100%);
    -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 28px), transparent 100%);
  }
}
/* Tablet and desktop: wrap so every chip is fully visible and the row has no scrollbar. */
@media (min-width: 768px) {
  .quick-row { flex-wrap: wrap; overflow-x: visible; padding-bottom: 0; }
}
.chip-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.quick-row .chip-btn { flex: 0 0 auto; min-height: 44px; white-space: nowrap; max-width: none; }
.chip-btn.added { background: var(--color-secondary-container); border-color: var(--ui-primary); color: var(--ui-primary); }
/* Dark mode contrast (WCAG AA). The default divider (#33415f) is only 1.5:1 on
 * the card, so editor controls use the outline token (3.2:1 on cards, 4.0:1 on
 * the page) for their boundaries, and placeholders are not faded further.
 * Use html.dark (not :global(html.dark)) so Vue scopes the rule to the editor
 * instead of compiling it onto <html> itself. */
html.dark .opt-ed .chip-btn { color: var(--ink); }
html.dark .opt-ed .chip-btn:not([aria-pressed="true"]):not(.added) { border-color: var(--md-sys-color-outline); }
html.dark .opt-ed .input,
html.dark .opt-ed .stepper-qty { border-color: var(--md-sys-color-outline); }
html.dark .opt-ed .input::placeholder { opacity: 1; }
html.dark .opt-ed .input.bare { border-color: transparent; }
html.dark .opt-ed .add-line,
html.dark .opt-ed .preset-btn { color: var(--ink); border: 1px solid var(--md-sys-color-outline); }
html.dark .opt-ed .add-line { background: var(--color-secondary-container); color: var(--color-on-secondary-container); }
.terms { display: grid; grid-template-columns: 1fr; gap: 10px; }
@media (min-width: 720px) { .terms { grid-template-columns: 1fr 1fr 1fr; } }
.chip-btn[aria-pressed="true"] { background: var(--color-secondary-container); border-color: var(--ui-primary); color: var(--ui-primary); }
.items { display: grid; gap: 10px; }
.item { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 10px; background: var(--bg); border-radius: var(--qm-radius-md); }
.item .input { background: var(--color-surface); }
.name-row { display: flex; align-items: center; gap: 4px; }
.name-row .iname { flex: 1; min-width: 0; }
.nums { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; }
.mini { display: grid; gap: 3px; flex: 1 1 84px; min-width: 0; }
.mini > span { font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2); padding-left: 2px; }
.rm { flex: 0 0 auto; }
.qty { text-align: center; padding: 10px 4px; }
.cost .input { color: var(--ink-2); }
.price-ro { min-height: 44px; display: flex; align-items: center; padding: 0 12px; border-radius: var(--qm-radius-md); background: var(--color-surface-variant); color: var(--color-on-surface-variant); font-weight: 700; }
.price-problem { margin: 0; color: var(--red); font-size: 13px; font-weight: 600; }
/* qty x price, only when it differs from the price */
.line-total { flex: 0 0 auto; min-height: 44px; display: flex; align-items: center; margin-left: auto; font-weight: 700; color: var(--ink); white-space: nowrap; }
.feats { display: grid; gap: 2px; min-width: 0; }
.feat-row { display: grid; min-width: 0; }
.feat { display: flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
/* flex-basis 0 so the input yields to the 44px X instead of overflowing the row. */
.feat .bare { flex: 1 1 0%; min-width: 0; width: auto; }
.dot { color: var(--color-success); flex: 0 0 18px; }
.feat-x {
  flex: 0 0 44px; width: 44px; height: 44px; min-width: 44px; min-height: 44px; border: 0; border-radius: var(--qm-radius-md);
  background: transparent; color: var(--ink-3); display: grid; place-items: center;
}
.feat-x:active { background: var(--bg); }
.feat-note { margin: -2px 0 6px 24px; font-size: var(--qm-text-sm); font-weight: 500; line-height: 1.35; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 6px; border-top: 1px solid var(--line-2); }
.actions :deep(button) { min-height: 44px; }
.chip-btn > :first-child { flex: 0 0 auto; width: 1rem; height: 1rem; }
/* Compact pill: - qty + in one rounded outline, every part 44px tall. */
.stepper-qty { flex: 0 0 auto; display: flex; align-items: stretch; border: 1px solid var(--line); border-radius: var(--radius-full); background: var(--color-surface); overflow: hidden; }
.stepper-qty .qty { width: 44px; min-height: 44px; border: 0; border-radius: 0; background: transparent; text-align: center; padding-left: 2px; padding-right: 2px; box-shadow: none; }
.step-btn { flex: 0 0 44px; min-width: 44px; min-height: 44px; border: 0; background: transparent; color: var(--ink); display: grid; place-items: center; }
.step-btn:active { background: var(--bg); }
.step-btn:disabled { opacity: .4; }
</style>
