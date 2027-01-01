<script setup lang="ts">
import { cloneOption, catalogPrice, uid } from '~/utils/helpers'

definePageMeta({ layout: false })

const route = useRoute()
const router = useRouter()
const { state } = useStore()
const { can } = useSession()
if (!can.manage) await navigateTo('/')
const { templatesForTrade, catalogForTrade, copy } = useTrade()
const shownCatalog = computed(() => catalogForTrade(state.catalog))
const t = computed(() => templatesForTrade(state.templates).find((x) => x.id === route.params.id))
if (!t.value) await navigateTo('/pricebook?tab=templates')
const fresh = reactive(new Set<string>())

function addOption() {
  const o = { id: uid(), tier: ['Good', 'Better', 'Best'][t.value!.options.length] ?? `Option ${t.value!.options.length + 1}`, name: '', tagline: '', badge: '', features: [], items: [] }
  fresh.add(o.id)
  t.value!.options.push(o)
}
function onlyRecommend(id: string) {
  for (const o of t.value!.options) if (o.id !== id) o.badge = ''
}
function dupOption(i: number) {
  const c = cloneOption(t.value!.options[i]!)
  c.badge = ''
  c.name = `${c.name} (copy)`
  fresh.add(c.id)
  t.value!.options.splice(i + 1, 0, c)
}
function moveOption(i: number, dir: -1 | 1) {
  const o = t.value!.options
  const [x] = o.splice(i, 1)
  o.splice(i + dir, 0, x!)
}
function toggleAddOn(id: string) {
  const a = t.value!.addOnIds
  const i = a.indexOf(id)
  if (i >= 0) a.splice(i, 1)
  else a.push(id)
}
function remove() {
  if (!confirm(`Delete the "${t.value!.name}" template? Quotes already written from it are kept.`)) return
  state.templates.splice(state.templates.indexOf(t.value!), 1)
  router.replace('/pricebook?tab=templates')
}
</script>

<template>
  <div v-if="t">
    <header class="topbar">
      <div class="side"><UButton to="/pricebook?tab=templates" color="neutral" variant="ghost" icon="i-lucide-chevron-left" class="header-action">Templates</UButton></div>
      <h1>{{ t.name || 'Template' }}</h1>
      <div class="side end"><UButton v-if="can.manage" color="error" variant="ghost" icon="i-lucide-trash-2" class="header-action" @click="remove">Delete</UButton></div>
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px + var(--syncchip-h, 0px))">
      <p v-if="!can.manage" class="muted" style="margin:4px 4px 10px;font-size:14px">Only owners and admins can change templates. Use this one from New quote.</p>
      <fieldset :disabled="!can.manage" style="border:0;margin:0;padding:0;min-width:0">
      <div class="card pad template-details">
        <label class="field"><span>Template name (becomes the quote title)</span><input v-model="t.name" class="input"></label>
        <label class="field"><span>Category</span><input v-model="t.category" class="input" :placeholder="copy.templateCategoryPlaceholder"></label>
      </div>

      <div class="section-title">Options <span class="count">{{ t.options.length }}</span></div>
      <div class="opts">
        <OptionEditor
          v-for="(o, i) in t.options" :key="o.id" :option="o" :index="i" :count="t.options.length" :start-open="fresh.has(o.id)"
          @remove="t.options.splice(i, 1)" @duplicate="dupOption(i)" @move="moveOption(i, $event)" @highlight="onlyRecommend(o.id)"
        />
        <UButton class="add-opt" color="primary" variant="outline" icon="i-lucide-plus" @click="addOption">Add option</UButton>
      </div>

      <div class="section-title">Extras offered with this template</div>
      <div class="list">
        <label v-for="c in shownCatalog" :key="c.id" class="list-row extra-row">
          <input type="checkbox" :checked="t.addOnIds.includes(c.id)" style="width:22px;height:22px;accent-color:var(--blue)" @change="toggleAddOn(c.id)">
          <span class="grow"><span>{{ c.name }}</span><div class="sub">{{ c.category }}</div></span>
          <span class="tabular muted">{{ catalogPrice(c) }}</span>
        </label>
      </div>
      </fieldset>
    </div>
  </div>
  <div v-else class="page">
    <EmptyState icon="i-lucide-files" title="Template not found">
      <template #action><UButton to="/pricebook?tab=templates" color="neutral" variant="outline">Back</UButton></template>
    </EmptyState>
  </div>
</template>

<style scoped>
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.header-action { min-height: 44px; }
.template-details { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 12px; margin-top: 4px; }
.opts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 440px), 1fr)); gap: 12px; align-items: start; }
.add-opt {
  min-height: 64px; border: 2px dashed var(--color-outline); border-radius: var(--qm-radius); justify-content: center;
}
.extra-row { cursor: pointer; }
.extra-row .grow { overflow-wrap: anywhere; }
.extra-row .sub { white-space: normal; overflow-wrap: anywhere; }
.extra-row .tabular { flex: 0 0 auto; }
</style>
