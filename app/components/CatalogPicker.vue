<script setup lang="ts">
import type { CatalogItem } from '~/utils/types'
import { money } from '~/utils/helpers'

const props = defineProps<{ title?: string }>()
const emit = defineEmits<{ pick: [item: CatalogItem | null], close: [] }>()
const { state } = useStore()

const search = ref('')
const cat = ref('All')
const cats = computed(() => ['All', ...new Set(state.catalog.map((c) => c.category))])
const list = computed(() => {
  const s = search.value.trim().toLowerCase()
  return state.catalog.filter((c) =>
    (cat.value === 'All' || c.category === cat.value) && (!s || c.name.toLowerCase().includes(s)))
})
</script>

<template>
  <div class="sheet-backdrop" @click.self="emit('close')">
    <div class="sheet">
      <div class="grab" />
      <div class="row" style="margin-bottom:10px">
        <h2 style="font-size:19px">{{ props.title ?? 'Add item' }}</h2>
        <span class="spacer" />
        <button class="btn ghost sm" @click="emit('pick', null)">Custom item</button>
      </div>
      <input v-model="search" class="input" placeholder="Search pricebook" autofocus>
      <div class="cats">
        <button v-for="c in cats" :key="c" class="cat" :class="{ on: c === cat }" @click="cat = c">{{ c }}</button>
      </div>
      <button v-for="c in list" :key="c.id" class="pick-row" @click="emit('pick', c)">
        <span>
          <strong>{{ c.name }}</strong>
          <span class="muted" style="display:block;font-size:13px">{{ c.category }}</span>
        </span>
        <span class="tabular" style="font-weight:700">{{ money(c.price) }}</span>
      </button>
      <p v-if="!list.length" class="muted" style="text-align:center;padding:24px 0">Nothing matches. Use "Custom item".</p>
    </div>
  </div>
</template>

<style scoped>
.cats { display: flex; gap: 6px; overflow-x: auto; padding: 10px 0; scrollbar-width: none; }
.cat { border: 1px solid var(--line); background: #fff; border-radius: 999px; padding: 6px 12px; font-size: 14px; font-weight: 600; white-space: nowrap; }
.cat.on { background: var(--navy); border-color: var(--navy); color: #fff; }
.pick-row {
  width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; text-align: left;
  background: none; border: 0; border-bottom: 1px solid var(--line); padding: 12px 4px; font-size: 15px;
}
.pick-row:active { background: var(--bg); }
</style>
