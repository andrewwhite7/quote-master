<script setup lang="ts">
const route = useRoute()
const { can } = useSession()
const allTabs = [
  { to: '/', label: 'Quotes', match: (p: string) => p === '/' || p.startsWith('/q/'),
    icon: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h5M9 13h7M9 17h5' },
  { to: '/jobs', label: 'Jobs', match: (p: string) => p.startsWith('/jobs') || p.startsWith('/invoices'),
    icon: 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm3 8h3v3H8v-3Z' },
  { to: '/customers', label: 'Customers', match: (p: string) => p.startsWith('/customers'),
    icon: 'M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm10 8v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.15a3.5 3.5 0 0 1 0 6.7' },
  { to: '/pricebook', label: 'Pricebook', match: (p: string) => p.startsWith('/pricebook') || p.startsWith('/templates'),
    icon: 'M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2V5Zm0 16a2 2 0 0 1 2-2h12v2H6M8 7h6M8 11h4' },
  { to: '/settings', label: 'Settings', match: (p: string) => p.startsWith('/settings') || p.startsWith('/team'),
    icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.5 7.5 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.5 7.5 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z' },
]
const tabs = computed(() => allTabs.filter((tab) => tab.to !== '/pricebook' || can.manage))
</script>

<template>
  <div>
    <slot />
    <nav class="tabbar no-print">
      <NuxtLink v-for="t in tabs" :key="t.to" :to="t.to" class="tab" :class="{ on: t.match(route.path) }">
        <svg viewBox="0 0 24 24" width="25" height="25" aria-hidden="true">
          <path :d="t.icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>{{ t.label }}</span>
      </NuxtLink>
    </nav>
  </div>
</template>

<style scoped>
.tabbar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 25;
  display: flex; justify-content: center; gap: 8px;
  padding: 6px 8px calc(var(--safe-bottom) + 6px);
  background: rgba(255, 255, 255, .92);
  backdrop-filter: saturate(180%) blur(18px); -webkit-backdrop-filter: saturate(180%) blur(18px);
  border-top: 1px solid var(--line);
}
.tab {
  flex: 0 1 140px; min-height: 50px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  font-size: var(--qm-text-xs); font-weight: 600; color: var(--ink-3); border-radius: var(--qm-radius-md);
}
.tab.on { color: var(--navy); }
.tab.on svg { stroke-width: 2.2; }
</style>
