<script setup lang="ts">
import { cloneOption, catalogPrice, uid } from '~/utils/helpers'

definePageMeta({ layout: false })

const route = useRoute()
const router = useRouter()
const { state } = useStore()
const { can } = useSession()
if (!can.manage) await navigateTo('/')
const t = computed(() => state.templates.find((x) => x.id === route.params.id))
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
      <div class="side"><NuxtLink to="/pricebook?tab=templates" class="btn ghost sm" style="padding-left:4px">‹ Templates</NuxtLink></div>
      <h1>{{ t.name || 'Template' }}</h1>
      <div class="side end"><button v-if="can.manage" class="btn ghost sm danger" @click="remove">Delete</button></div>
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px)">
      <p v-if="!can.manage" class="muted" style="margin:4px 4px 10px;font-size:14px">Only owners and admins can change templates. Use this one from New quote.</p>
      <fieldset :disabled="!can.manage" style="border:0;margin:0;padding:0;min-width:0">
      <div class="card pad grid2" style="margin-top:4px">
        <label class="field"><span>Template name (becomes the quote title)</span><input v-model="t.name" class="input"></label>
        <label class="field"><span>Category</span><input v-model="t.category" class="input" placeholder="Springs, Openers, Doors…"></label>
      </div>

      <div class="section-title">Options <span class="count">{{ t.options.length }}</span></div>
      <div class="opts">
        <OptionEditor
          v-for="(o, i) in t.options" :key="o.id" :option="o" :index="i" :count="t.options.length" :start-open="fresh.has(o.id)"
          @remove="t.options.splice(i, 1)" @duplicate="dupOption(i)" @move="moveOption(i, $event)" @highlight="onlyRecommend(o.id)"
        />
        <button class="add-opt" @click="addOption"><span>+</span>Add option</button>
      </div>

      <div class="section-title">Extras offered with this template</div>
      <div class="list">
        <label v-for="c in state.catalog" :key="c.id" class="list-row" style="cursor:pointer">
          <input type="checkbox" :checked="t.addOnIds.includes(c.id)" style="width:22px;height:22px;accent-color:var(--blue)" @change="toggleAddOn(c.id)">
          <span class="grow"><span>{{ c.name }}</span><div class="sub">{{ c.category }}</div></span>
          <span class="tabular muted">{{ catalogPrice(c) }}</span>
        </label>
      </div>
      </fieldset>
    </div>
  </div>
  <div v-else class="page empty"><h2>Template not found</h2><NuxtLink to="/pricebook?tab=templates" class="btn" style="margin-top:12px">Back</NuxtLink></div>
</template>

<style scoped>
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.opts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 440px), 1fr)); gap: 12px; align-items: start; }
.add-opt {
  min-height: 64px; border: 2px dashed var(--color-outline); border-radius: var(--qm-radius); background: transparent;
  color: var(--blue); font-weight: 700; font-size: var(--text-body); display: flex; align-items: center; justify-content: center; gap: 8px;
}
.add-opt span { font-size: var(--qm-text-2xl); line-height: 1; }
</style>
