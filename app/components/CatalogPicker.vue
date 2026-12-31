<script setup lang="ts">
import type { CatalogItem } from '~/utils/types'
import { money, catalogPrice, variantHint } from '~/utils/helpers'
import { pickerEmptyCopy } from '~/utils/emptyState'

// allowCustom: false hides "Custom item" (techs can't set their own prices on quotes).
const props = withDefaults(defineProps<{ title?: string, showPrices?: boolean, allowCustom?: boolean }>(), { showPrices: true, allowCustom: true })
const emit = defineEmits<{ pick: [item: CatalogItem | null, variantId?: string], close: [] }>()
const { state } = useStore()
const { can } = useSession()
const { catalogForTrade } = useTrade()
const shownCatalog = computed(() => catalogForTrade(state.catalog))
const { recentIds, recordPick } = useRecentPicks()

const search = ref('')
const cat = ref('All')
const open = ref<string | null>(null)
const openRecent = ref<string | null>(null)
const cats = computed(() => ['All', ...new Set(shownCatalog.value.map((c) => c.category))])
const list = computed(() => {
  const s = search.value.trim().toLowerCase()
  return shownCatalog.value.filter((c) =>
    (cat.value === 'All' || c.category === cat.value)
    && (!s || c.name.toLowerCase().includes(s) || c.variants?.some((v) => v.name.toLowerCase().includes(s))))
})
const catalogPickerEmpty = computed(() => pickerEmptyCopy({
  kind: 'catalog',
  total: shownCatalog.value.length,
  query: search.value,
  hasFilters: cat.value !== 'All',
  manage: can.manage,
}))
function resetCatalogPicker() {
  search.value = ''
  cat.value = 'All'
}

// Recently added (#129): the last few distinct items this person picked on
// this device, newest first. Resolved against the live catalog so items
// deleted from the pricebook drop out on their own. Hidden as soon as a
// search starts; empty when there's no history.
const recentItems = computed(() => {
  if (search.value.trim()) return []
  const byId = new Map(shownCatalog.value.map((c) => [c.id, c]))
  return recentIds()
    .map((id) => byId.get(id))
    .filter((c): c is CatalogItem => !!c)
    .slice(0, 5)
})

// Every catalog pick funnels through here so the recents hook lives in the
// picker layer, whichever screen opened the sheet.
function pickItem(c: CatalogItem, variantId?: string) {
  recordPick(c.id)
  emit('pick', c, variantId)
}

function tap(c: CatalogItem) {
  if (c.variants?.length) open.value = open.value === c.id ? null : c.id
  else pickItem(c)
}

function tapRecent(c: CatalogItem) {
  if (c.variants?.length) openRecent.value = openRecent.value === c.id ? null : c.id
  else pickItem(c)
}
</script>

<template>
  <div class="sheet-backdrop" @click.self="emit('close')">
    <div class="sheet">
      <div class="grab" />
      <div class="sheet-head">
        <h2>{{ props.title ?? 'Add from pricebook' }}</h2>
        <UButton color="neutral" variant="ghost" size="xl" class="min-h-11" @click="emit('close')">Cancel</UButton>
      </div>
      <UInput v-model="search" class="w-full" type="search" size="xl" icon="i-lucide-search" placeholder="Search pricebook" />
      <div class="pills categories" style="margin:12px 0" role="group" aria-label="Category">
        <button v-for="c in cats" :key="c" :class="{ on: c === cat }" :aria-pressed="c === cat" @click="cat = c">{{ c }}</button>
      </div>

      <div v-if="recentItems.length" class="recents">
        <p class="muted recents-head">Recently added</p>
        <div class="list">
          <template v-for="c in recentItems" :key="`recent-${c.id}`">
            <button class="list-row" @click="tapRecent(c)">
              <span class="grow">
                <strong>{{ c.name }}</strong>
                <div class="sub">{{ c.category }}<template v-if="c.variants?.length"> · {{ c.variants.length }} options</template></div>
              </span>
              <span v-if="showPrices" class="tabular price">{{ catalogPrice(c) }}</span>
              <UIcon v-if="c.variants?.length" name="i-lucide-chevron-down" class="chev size-5" :class="{ flip: openRecent === c.id }" />
            </button>
            <div v-if="openRecent === c.id" class="variants">
              <button v-for="v in c.variants" :key="v.id" class="variant" @click="pickItem(c, v.id)">
                <span>{{ v.name }}<small v-if="variantHint(v.name)" class="muted"> · {{ variantHint(v.name) }}</small></span>
                <span v-if="showPrices" class="tabular">{{ money(v.price) }}</span>
              </button>
            </div>
          </template>
        </div>
      </div>

      <div class="list">
        <button v-if="allowCustom" class="list-row custom" @click="emit('pick', null)">
          <span class="plus"><UIcon name="i-lucide-plus" class="size-5" /></span>
          <span class="grow"><strong>Custom item</strong><div class="sub">{{ showPrices ? 'Type your own name and price' : 'Type your own item' }}</div></span>
        </button>
        <template v-for="c in list" :key="c.id">
          <button class="list-row" @click="tap(c)">
            <span class="grow">
              <strong>{{ c.name }}</strong>
              <div class="sub">{{ c.category }}<template v-if="c.variants?.length"> · {{ c.variants.length }} options</template></div>
            </span>
            <span v-if="showPrices" class="tabular price">{{ catalogPrice(c) }}</span>
            <UIcon v-if="c.variants?.length" name="i-lucide-chevron-down" class="chev size-5" :class="{ flip: open === c.id }" />
          </button>
          <div v-if="open === c.id" class="variants">
            <button v-for="v in c.variants" :key="v.id" class="variant" @click="pickItem(c, v.id)">
              <span>{{ v.name }}<small v-if="variantHint(v.name)" class="muted"> · {{ variantHint(v.name) }}</small></span>
              <span v-if="showPrices" class="tabular">{{ money(v.price) }}</span>
            </button>
          </div>
        </template>
      </div>
      <EmptyState v-if="!list.length" compact :icon="catalogPickerEmpty.icon" :title="catalogPickerEmpty.title">
        {{ catalogPickerEmpty.body }}
        <template v-if="catalogPickerEmpty.action" #action>
          <UButton
            v-if="catalogPickerEmpty.action.to"
            :to="catalogPickerEmpty.action.to"
            size="xl"
          >{{ catalogPickerEmpty.action.label }}</UButton>
          <UButton
            v-else
            size="xl"
            color="neutral"
            variant="outline"
            @click="resetCatalogPicker"
          >{{ catalogPickerEmpty.action.label }}</UButton>
        </template>
      </EmptyState>
    </div>
  </div>
</template>

<style scoped>
.price { font-weight: 700; font-size: var(--text-body); }
.plus { width: 32px; height: 32px; border-radius: var(--qm-radius-md); background: var(--blue-soft); color: var(--blue); display: grid; place-items: center; font-size: var(--qm-text-2xl); font-weight: 600; }
.custom strong { color: var(--blue); }
.chev { transition: transform .2s; }
.chev.flip { transform: rotate(180deg); }
.variants { background: var(--bg); padding: 6px 12px 10px 28px; display: grid; gap: 6px; border-bottom: 1px solid var(--line-2); }
.variant {
  display: flex; justify-content: space-between; align-items: center; min-height: 46px; padding: 0 14px;
  background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius-md); font-size: var(--text-body); font-weight: 600;
}
.variant:active { border-color: var(--blue); background: var(--blue-soft); }
.categories { flex-wrap: wrap; overflow: visible; }
.categories button { max-width: 100%; overflow-wrap: anywhere; }
.list-row .grow strong, .list-row .sub, .variant > span:first-child { overflow-wrap: anywhere; }
.list-row .sub { white-space: normal; }
.price, .chev, .variant > span:last-child { flex: 0 0 auto; }
.variant { gap: 12px; }
.recents { margin-bottom: 12px; }
.recents-head { margin: 0 4px 8px; font-size: 13px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; }
</style>
