<script setup lang="ts">
import type { SavedCustomer } from '~/utils/types'

const emit = defineEmits<{ pick: [c: SavedCustomer], new: [], close: [] }>()
const { state } = useStore()
const search = ref('')

const list = computed(() => {
  const s = search.value.trim().toLowerCase()
  const d = s.replace(/\D/g, '')
  return state.customers
    .filter((c) => !s || [c.name, c.address, c.email].some((x) => x.toLowerCase().includes(s)) || (d.length >= 3 && c.phone.replace(/\D/g, '').includes(d)))
    .slice(0, 60)
})
</script>

<template>
  <div class="sheet-backdrop" @click.self="emit('close')">
    <div class="sheet">
      <div class="grab" />
      <div class="sheet-head"><h2>Choose customer</h2><button class="btn ghost sm" @click="emit('close')">Cancel</button></div>
      <input v-model="search" class="input" type="search" placeholder="Search name, phone, address" autofocus>
      <div class="list" style="margin-top:12px">
        <button class="list-row" @click="emit('new')">
          <span class="plus">+</span>
          <span class="grow"><strong style="color:var(--blue)">New customer</strong><div class="sub">Type their details on the quote; they save automatically</div></span>
        </button>
        <button v-for="c in list" :key="c.id" class="list-row" @click="emit('pick', c)">
          <span class="grow">
            <strong>{{ c.name }}</strong>
            <div class="sub">{{ [c.address, c.phone].filter(Boolean).join(' · ') || c.email }}</div>
          </span>
          <UIcon name="i-lucide-chevron-right" class="chev size-5" />
        </button>
      </div>
      <p v-if="!list.length" class="muted" style="text-align:center;padding:16px 0">{{ state.customers.length ? 'No match.' : 'No saved customers yet.' }}</p>
    </div>
  </div>
</template>

<style scoped>
.plus { width: 32px; height: 32px; border-radius: var(--qm-radius-md); background: var(--blue-soft); color: var(--blue); display: grid; place-items: center; font-size: var(--qm-text-2xl); font-weight: 600; }
</style>
