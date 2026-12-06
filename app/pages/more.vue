<script setup lang="ts">
// The More tab (phones, iPad portrait): everything that isn't a main tab.
// On iPad landscape and desktop these sit directly in the sidebar.
import { navItems } from '~/utils/nav'

const { can } = useSession()
const items = computed(() => navItems(can).filter((i) => i.more))
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">More</h1>
    <div class="list">
      <NuxtLink v-for="i in items" :key="i.to" :to="i.to" class="list-row">
        <span class="more-ico"><UIcon :name="i.icon" class="size-5" /></span>
        <span class="grow"><strong>{{ i.label }}</strong><div class="sub">{{ i.hint }}</div></span>
        <UIcon name="i-lucide-chevron-right" class="chev size-5" />
      </NuxtLink>
    </div>
  </div>
</template>

<style scoped>
.more-ico { flex: 0 0 36px; height: 36px; border-radius: var(--qm-radius-md); display: grid; place-items: center; background: var(--bg); color: var(--ui-primary); }
.chev { color: var(--ink-3); }
</style>
