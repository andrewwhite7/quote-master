<script setup lang="ts">
import type { CatalogItem, QuoteOption } from '~/utils/types'
import { money, optionTotal, catalogPrice, variantHint, uid, listedOptions } from '~/utils/helpers'
import { emptyListCopy, filteredEmptyCopy, listEmptyKind } from '~/utils/emptyState'

const { state } = useStore()
const { can, session } = useSession()
const { catalogForTrade, templatesForTrade } = useTrade()
const shownCatalog = computed(() => catalogForTrade(state.catalog))
const shownTemplates = computed(() => templatesForTrade(state.templates))
if (!can.manage) await navigateTo('/')
const route = useRoute()
const router = useRouter()

const tab = computed({
  get: () => (route.query.tab === 'templates' ? 'templates' : 'items'),
  set: (v) => router.replace({ query: v === 'templates' ? { tab: 'templates' } : {} }),
})

// --- items ---
const search = ref('')
// Categories are collapsible sections (issue #124). Searching opens every
// section that has a match, so search still covers all categories.
const openCats = ref(new Set<string>())
const lastCat = ref('')
const searching = computed(() => search.value.trim() !== '')
const isOpen = (name: string) => searching.value || openCats.value.has(name)
function toggleCat(name: string) {
  const next = new Set(openCats.value)
  if (next.has(name)) next.delete(name)
  else { next.add(name); lastCat.value = name }
  openCats.value = next
}
const editing = ref<CatalogItem | null>(null)
const creating = ref(false)
const groups = computed(() => {
  const s = search.value.trim().toLowerCase()
  const m = new Map<string, CatalogItem[]>()
  for (const c of shownCatalog.value) {
    if (s && !c.name.toLowerCase().includes(s)) continue
    if (!m.has(c.category)) m.set(c.category, [])
    m.get(c.category)!.push(c)
  }
  return [...m].sort((a, b) => a[0].localeCompare(b[0]))
})
const gm = (c: CatalogItem) => (c.price > 0 && c.cost ? Math.round(((c.price - c.cost) / c.price) * 100) : null)

// --- templates ---
/** Template list. A missing options array or a null option must not blank the page. */
function templateBits(options: unknown) {
  const all = listedOptions<QuoteOption>(options)
  const priced = all.filter((o) => Array.isArray(o.items))
  return {
    count: all.length,
    names: all.map((o) => o.name || o.tier).filter(Boolean).join(' · '),
    from: priced.length ? `from ${money(Math.min(...priced.map((o) => optionTotal(o))))}` : '',
  }
}
function newTemplate() {
  const t = { id: uid(), name: 'New template', category: 'Custom', options: [], addOnIds: [] }
  state.templates.push(t)
  router.push(`/templates/${t.id}`)
}
const catalogVisible = computed(() => groups.value.reduce((n, [, items]) => n + items.length, 0))
const catalogKind = computed(() => listEmptyKind({
  total: shownCatalog.value.length,
  visible: catalogVisible.value,
  query: search.value,
}))
const catalogEmpty = computed(() => emptyListCopy('pricebook', can))
const catalogFiltered = computed(() => filteredEmptyCopy({ query: search.value, noun: 'pricebook items', hasFilters: false }))
const templatesEmpty = computed(() => emptyListCopy('templates', can))
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <div class="row">
        <h1 class="large-title" style="flex:1">Pricebook</h1>
        <template v-if="can.manage">
          <UButton v-if="tab === 'items'" size="xl" class="min-h-11" @click="creating = true">+ Item</UButton>
          <UButton v-else size="lg" class="new-template" @click="newTemplate">+ Template</UButton>
        </template>
      </div>

      <div class="seg" style="margin-bottom:14px">
        <button :class="{ on: tab === 'items' }" @click="tab = 'items'">Items · {{ shownCatalog.length }}</button>
        <button :class="{ on: tab === 'templates' }" @click="tab = 'templates'">Templates · {{ shownTemplates.length }}</button>
      </div>

      <template v-if="tab === 'items'">
        <UInput v-model="search" class="w-full" type="search" size="xl" icon="i-lucide-search" placeholder="Search items" />

        <EmptyState v-if="catalogKind === 'empty'" :icon="catalogEmpty.icon" :title="catalogEmpty.title">
          {{ catalogEmpty.body }}
          <template v-if="catalogEmpty.action" #action>
            <UButton v-if="session.member?.role === 'owner'" to="/settings#housecall-import" size="xl" color="neutral" variant="outline" class="min-h-11">Import from Housecall Pro</UButton>
            <UButton size="xl" class="min-h-11" @click="creating = true">{{ catalogEmpty.action.label }}</UButton>
          </template>
        </EmptyState>
        <EmptyState v-else-if="catalogKind === 'filtered'" :icon="catalogFiltered.icon" :title="catalogFiltered.title">
          {{ catalogFiltered.body }}
          <template #action>
            <UButton size="xl" color="neutral" variant="outline" class="min-h-11" @click="search = ''">{{ catalogFiltered.actionLabel }}</UButton>
          </template>
        </EmptyState>

        <template v-for="([name, items], gi) in groups" :key="name">
          <h2 class="cat-head">
            <button type="button" class="cat-toggle" :aria-expanded="isOpen(name)" :aria-controls="`cat-${gi}`" @click="toggleCat(name)">
              <span class="cat-name">{{ name }}</span>
              <span class="count">{{ items.length }}</span>
              <UIcon name="i-lucide-chevron-down" class="cat-chev size-5" :class="{ open: isOpen(name) }" />
            </button>
          </h2>
          <div v-show="isOpen(name)" :id="`cat-${gi}`" class="list">
            <button v-for="c in items" :key="c.id" class="list-row" @click="editing = c">
              <span class="grow">
                <strong>{{ c.name }}</strong>
                <div class="sub">
                  <template v-if="c.variants?.length">{{ c.variants.length }} options · {{ c.variants.map(v => variantHint(v.name) ? `${v.name} (${variantHint(v.name)})` : v.name).join(', ') }}</template>
                  <template v-else-if="c.description">{{ c.description }}</template>
                  <template v-else>{{ c.unit || 'No description' }}</template>
                </div>
              </span>
              <span style="text-align:right">
                <span v-if="c.starter && !(c.price > 0)" class="set-price" data-testid="set-price-badge">Set price</span>
                <div v-else class="tabular" style="font-weight:700;white-space:nowrap">{{ catalogPrice(c) }}</div>
                <div v-if="state.settings.showMargins && !c.variants?.length && gm(c) !== null" class="gm">{{ gm(c) }}% GM</div>
              </span>
              <UIcon name="i-lucide-chevron-right" class="chev size-5" />
            </button>
          </div>
        </template>
      </template>

      <template v-else>
        <p class="muted" style="margin:0 4px 14px;font-size:15px">
          A template is a set of options that loads into a new quote in one tap. Build one here from your pricebook, or open any quote and use <strong>More → Save as template</strong>.
        </p>
        <EmptyState v-if="!shownTemplates.length" :icon="templatesEmpty.icon" :title="templatesEmpty.title">
          {{ templatesEmpty.body }}
          <template v-if="templatesEmpty.action" #action>
            <UButton size="xl" class="min-h-11" @click="newTemplate">{{ templatesEmpty.action.label }}</UButton>
          </template>
        </EmptyState>
        <div v-else class="list">
          <NuxtLink v-for="t in shownTemplates" :key="t.id" :to="`/templates/${t.id}`" class="list-row template-row">
            <span class="tpl-ico">{{ templateBits(t.options).count }}</span>
            <span class="grow">
              <strong>{{ t.name }}</strong>
              <div class="sub">{{ templateBits(t.options).names || 'No options yet' }}</div>
            </span>
            <span class="tabular muted" style="font-size:14px;white-space:nowrap">
              {{ templateBits(t.options).from }}
            </span>
            <UIcon name="i-lucide-chevron-right" class="chev size-5" />
          </NuxtLink>
        </div>
      </template>
    </div>

    <ItemEditor v-if="creating" :default-category="lastCat" @close="creating = false" />
    <ItemEditor v-if="editing" :item="editing" @close="editing = null" />
  </div>
</template>

<style scoped>
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.set-price { display: inline-flex; align-items: center; min-height: 28px; padding: 0 10px; border-radius: var(--radius-full); background: var(--color-warning-container); color: var(--color-warning); border: 1px solid var(--color-warning-outline); font-size: var(--qm-text-sm); font-weight: 700; white-space: nowrap; }
.gm { font-size: var(--qm-text-xs); font-weight: 700; color: var(--green); margin-top: 2px; }
.tpl-ico { flex: 0 0 40px; height: 40px; border-radius: var(--qm-radius-md); background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-weight: 800; }
.cat-head { margin: var(--space-4) 0 var(--space-2); font-size: inherit; }
.cat-toggle { width: 100%; min-height: 48px; display: flex; align-items: center; gap: var(--space-2); padding: 0 var(--space-3); text-align: left; background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius-lg); color: var(--ink); }
.cat-toggle:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.cat-name { flex: 1; min-width: 0; font-size: var(--qm-text-lg); font-weight: 700; overflow-wrap: anywhere; }
.cat-chev { flex: 0 0 auto; color: var(--ink-3); transition: transform .15s ease; }
.cat-chev.open { transform: rotate(180deg); }
@media (prefers-reduced-motion: reduce) { .cat-chev { transition: none; } }
.list-row .grow strong, .list-row .sub { overflow-wrap: anywhere; }
.list-row .sub { white-space: normal; }
.chev { flex: 0 0 auto; }
.new-template { min-height: 48px; }
.template-row .grow { overflow-wrap: anywhere; }
.template-row .sub { white-space: normal; overflow-wrap: anywhere; }
.template-row .chev { flex: 0 0 auto; }
</style>
