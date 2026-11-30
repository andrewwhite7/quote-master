<script setup lang="ts">
import { cloneOption, money, uid } from '~/utils/helpers'

const route = useRoute()
const router = useRouter()
const { state } = useStore()
const t = computed(() => state.templates.find((x) => x.id === route.params.id))

function addOption() {
  t.value!.options.push({ id: uid(), tier: `Option ${t.value!.options.length + 1}`, name: '', tagline: '', badge: '', features: [], items: [] })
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
  if (!confirm(`Delete the "${t.value!.name}" template?`)) return
  state.templates.splice(state.templates.indexOf(t.value!), 1)
  router.replace('/templates')
}
</script>

<template>
  <div v-if="t">
    <header class="topbar">
      <NuxtLink to="/templates" class="btn ghost sm" style="padding-left:0">‹ Templates</NuxtLink>
      <h1 style="text-align:center">{{ t.name }}</h1>
      <button class="btn ghost sm danger" @click="remove">Delete</button>
    </header>
    <div class="page">
      <div class="card grid2" style="padding:14px">
        <label class="field"><span>Template name (also the quote title)</span><input v-model="t.name" class="input"></label>
        <label class="field"><span>Category</span><input v-model="t.category" class="input"></label>
      </div>

      <div class="section-title">Options</div>
      <div class="opts">
        <OptionEditor
          v-for="(o, i) in t.options" :key="o.id" :option="o" :index="i" :count="t.options.length"
          @remove="t.options.splice(i, 1)" @duplicate="t.options.splice(i + 1, 0, cloneOption(o))" @move="moveOption(i, $event)"
        />
        <button class="add-opt" @click="addOption"><span>+</span>Add option</button>
      </div>

      <div class="section-title">Extras offered with this template</div>
      <div class="card" style="padding:6px 14px">
        <label v-for="c in state.catalog" :key="c.id" class="row extra">
          <input type="checkbox" :checked="t.addOnIds.includes(c.id)" style="width:20px;height:20px" @change="toggleAddOn(c.id)">
          <span style="flex:1">{{ c.name }}</span>
          <span class="tabular muted">{{ money(c.price) }}</span>
        </label>
      </div>
    </div>
  </div>
</template>

<style scoped>
.opts { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 12px; }
@media (max-width: 400px) { .opts { grid-template-columns: 1fr; } }
.add-opt {
  min-height: 140px; border: 2px dashed var(--line); border-radius: var(--radius); background: transparent;
  color: var(--blue); font-weight: 700; font-size: 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
}
.add-opt span { font-size: 32px; line-height: 1; }
.extra { padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 15px; }
</style>
