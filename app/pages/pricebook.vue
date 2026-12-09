<script setup lang="ts">
import type { CatalogItem, QuoteOption } from '~/utils/types'
import { money, optionTotal, catalogPrice, uid, listedOptions } from '~/utils/helpers'

const { state } = useStore()
const { can } = useSession()
if (!can.manage) await navigateTo('/')
const route = useRoute()
const router = useRouter()

const tab = computed({
  get: () => (route.query.tab === 'templates' ? 'templates' : 'items'),
  set: (v) => router.replace({ query: v === 'templates' ? { tab: 'templates' } : {} }),
})

// --- items ---
const search = ref('')
const cat = ref('All')
const editing = ref<CatalogItem | null>(null)
const creating = ref(false)
const cats = computed(() => ['All', ...new Set(state.catalog.map((c) => c.category))])
const groups = computed(() => {
  const s = search.value.trim().toLowerCase()
  const m = new Map<string, CatalogItem[]>()
  for (const c of state.catalog) {
    if (cat.value !== 'All' && c.category !== cat.value) continue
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
        <button :class="{ on: tab === 'items' }" @click="tab = 'items'">Items · {{ state.catalog.length }}</button>
        <button :class="{ on: tab === 'templates' }" @click="tab = 'templates'">Templates · {{ state.templates.length }}</button>
      </div>

      <template v-if="tab === 'items'">
        <UInput v-model="search" class="w-full" type="search" size="xl" icon="i-lucide-search" placeholder="Search items" />
        <div class="pills categories" style="margin:12px 0 4px" role="group" aria-label="Category">
          <button v-for="c in cats" :key="c" :class="{ on: c === cat }" :aria-pressed="c === cat" @click="cat = c">{{ c }}</button>
        </div>

        <EmptyState v-if="!state.catalog.length" icon="i-lucide-book-open" title="Your pricebook is empty">
          Add the parts, labor and packages you sell. Give an item options (sizes, grades) when the price depends on them.
          <template #action><UButton v-if="can.manage" size="xl" class="min-h-11" @click="creating = true">Add first item</UButton></template>
        </EmptyState>

        <template v-for="[name, items] in groups" :key="name">
          <div class="section-title">{{ name }} <span class="count">{{ items.length }}</span></div>
          <div class="list">
            <button v-for="c in items" :key="c.id" class="list-row" @click="editing = c">
              <span class="grow">
                <strong>{{ c.name }}</strong>
                <div class="sub">
                  <template v-if="c.variants?.length">{{ c.variants.length }} options · {{ c.variants.map(v => v.name).join(', ') }}</template>
                  <template v-else-if="c.description">{{ c.description }}</template>
                  <template v-else>{{ c.unit || 'No description' }}</template>
                </div>
              </span>
              <span style="text-align:right">
                <div class="tabular" style="font-weight:700;white-space:nowrap">{{ catalogPrice(c) }}</div>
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
        <EmptyState v-if="!state.templates.length" icon="i-lucide-files" title="No templates yet">
          A template is a set of options that loads into a new quote in one tap.
          <template #action><UButton v-if="can.manage" size="xl" class="min-h-11" @click="newTemplate">New template</UButton></template>
        </EmptyState>
        <div v-else class="list">
          <NuxtLink v-for="t in state.templates" :key="t.id" :to="`/templates/${t.id}`" class="list-row template-row">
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

    <ItemEditor v-if="creating" :default-category="cat !== 'All' ? cat : ''" @close="creating = false" />
    <ItemEditor v-if="editing" :item="editing" @close="editing = null" />
  </div>
</template>

<style scoped>
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.gm { font-size: var(--qm-text-xs); font-weight: 700; color: var(--green); margin-top: 2px; }
.tpl-ico { flex: 0 0 40px; height: 40px; border-radius: var(--qm-radius-md); background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-weight: 800; }
.categories { flex-wrap: wrap; overflow: visible; }
.categories button { max-width: 100%; overflow-wrap: anywhere; }
.list-row .grow strong, .list-row .sub { overflow-wrap: anywhere; }
.list-row .sub { white-space: normal; }
.chev { flex: 0 0 auto; }
.new-template { min-height: 48px; }
.template-row .grow { overflow-wrap: anywhere; }
.template-row .sub { white-space: normal; overflow-wrap: anywhere; }
.template-row .chev { flex: 0 0 auto; }
</style>
