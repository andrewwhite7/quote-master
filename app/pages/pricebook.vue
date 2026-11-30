<script setup lang="ts">
import { uid } from '~/utils/helpers'

const { state } = useStore()
const search = ref('')
const groups = computed(() => {
  const s = search.value.trim().toLowerCase()
  const m = new Map<string, typeof state.catalog>()
  for (const c of state.catalog) {
    if (s && !c.name.toLowerCase().includes(s)) continue
    if (!m.has(c.category)) m.set(c.category, [])
    m.get(c.category)!.push(c)
  }
  return [...m]
})
function add() {
  state.catalog.unshift({ id: uid(), category: 'Other', name: '', price: 0 })
  search.value = ''
}
function remove(id: string) {
  const i = state.catalog.findIndex((c) => c.id === id)
  if (i >= 0) state.catalog.splice(i, 1)
}
const num = (v: string) => Number(v) || 0
</script>

<template>
  <div>
    <header class="topbar">
      <NuxtLink to="/templates" class="btn ghost sm" style="padding-left:0">‹ Templates</NuxtLink>
      <h1 style="text-align:center">Pricebook</h1>
      <button class="btn primary sm" @click="add">+ Item</button>
    </header>
    <div class="page">
      <p class="muted" style="margin:4px 4px 12px">Items you can drop into any option or offer as an extra. Editing a price here doesn't change templates or quotes that already use it.</p>
      <input v-model="search" class="input" placeholder="Search">
      <template v-for="[cat, items] in groups" :key="cat">
        <div class="section-title">{{ cat }}</div>
        <div class="card" style="padding:4px 12px">
          <div v-for="c in items" :key="c.id" class="pb">
            <input v-model="c.name" class="input bare" style="flex:1;min-width:160px" placeholder="Name">
            <input v-model="c.category" class="input bare cat" placeholder="Category">
            <label class="money-in"><span>$</span><input :value="c.price" class="input tabular" inputmode="decimal" @input="c.price = num(($event.target as HTMLInputElement).value)"></label>
            <label class="money-in cost"><span>c</span><input :value="c.cost ?? ''" class="input tabular" inputmode="decimal" placeholder="cost" @input="c.cost = num(($event.target as HTMLInputElement).value)"></label>
            <button class="btn ghost sm icon danger" @click="remove(c.id)">✕</button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pb { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 0; border-bottom: 1px solid var(--line); }
.cat { width: 110px; color: var(--ink-3); font-size: 14px; }
.money-in { position: relative; width: 96px; }
.money-in span { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: var(--ink-3); font-size: 14px; }
.money-in .input { padding-left: 20px; text-align: right; }
.money-in.cost .input { background: #fafbfc; color: var(--ink-3); }
</style>
