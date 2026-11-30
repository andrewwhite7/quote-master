<script setup lang="ts">
import { money, optionTotal, uid } from '~/utils/helpers'

const { state } = useStore()
const router = useRouter()

function add() {
  const t = { id: uid(), name: 'New template', category: 'Other', options: [], addOnIds: [] }
  state.templates.push(t)
  router.push(`/templates/${t.id}`)
}
</script>

<template>
  <div>
    <header class="topbar">
      <NuxtLink to="/" class="btn ghost sm" style="padding-left:0">‹ Quotes</NuxtLink>
      <h1 style="text-align:center">Templates</h1>
      <NuxtLink to="/pricebook" class="btn ghost sm">Pricebook</NuxtLink>
    </header>
    <div class="page">
      <p class="muted" style="margin:4px 4px 14px">A template is a set of options that loads into a new quote in one tap. Changes here don't affect quotes you've already written.</p>
      <NuxtLink v-for="t in state.templates" :key="t.id" :to="`/templates/${t.id}`" class="card trow">
        <div style="flex:1">
          <strong>{{ t.name }}</strong>
          <div class="muted" style="font-size:14px">{{ t.options.map(o => o.name).join(' · ') || 'No options yet' }}</div>
        </div>
        <div class="tabular muted" style="font-size:14px;white-space:nowrap">
          {{ t.options.length ? `${money(Math.min(...t.options.map(optionTotal)))}+` : '' }}
        </div>
      </NuxtLink>
      <button class="btn" style="margin-top:8px" @click="add">+ New template</button>
    </div>
  </div>
</template>

<style scoped>
.trow { display: flex; align-items: center; gap: 12px; padding: 14px 16px; margin-bottom: 8px; }
</style>
