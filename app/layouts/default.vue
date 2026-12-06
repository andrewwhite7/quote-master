<script setup lang="ts">
// The app shell for top-level screens (docs/DESIGN-SYSTEM.md §5):
// phones and iPad portrait get a bottom tab bar; iPad landscape and desktop
// (≥1024px) get a sidebar. Job and invoice detail also use this layout so the
// sidebar stays on desktop; they set `meta.compactTabs: false` to keep the
// phone / iPad-portrait stack (own top bar, back button, no tab bar). Other
// detail screens (a quote…) still use no layout.
import { navItems } from '~/utils/nav'
import { companyLabel, QA_SANDBOX_LABEL } from '~/utils/companyLabel'

const route = useRoute()
const { can, session } = useSession()
const { state } = useStore()

const items = computed(() => navItems(can))
const tabs = computed(() => items.value.filter((i) => i.tab))
const showCompactTabs = computed(() => route.meta.compactTabs !== false)
const isOn = (i: { match: (p: string) => boolean }) => i.match(route.path)
const tabbar = ref<HTMLElement>()
useBarHeight(tabbar, '--tabbar-h')
const company = computed(() => companyLabel(session.member?.orgName, state.settings.businessName))
</script>

<template>
  <div class="shell">
    <aside class="sidebar no-print" aria-label="Main menu">
      <div class="sb-head">
        <span class="sb-mark" aria-hidden="true">{{ company.slice(0, 1).toUpperCase() || 'S' }}</span>
        <strong class="sb-name" :class="{ full: company === QA_SANDBOX_LABEL }">{{ company }}</strong>
      </div>
      <nav class="sb-nav">
        <NuxtLink
          v-for="i in items.filter((x) => x.side)" :key="i.to" :to="i.to"
          class="sb-item" :class="{ on: isOn(i) }" :aria-current="isOn(i) ? 'page' : undefined"
        >
          <UIcon :name="i.icon" class="size-5 shrink-0" />
          <span>{{ i.label }}</span>
        </NuxtLink>
      </nav>
      <div class="sb-foot"><UIcon name="i-lucide-footprints" class="size-4" /> SquatchFlow</div>
    </aside>

    <div class="main">
      <slot />
    </div>

    <nav ref="tabbar" class="tabbar no-print" :class="{ 'compact-off': !showCompactTabs }" aria-label="Tabs">
      <NuxtLink
        v-for="t in tabs" :key="t.to" :to="t.to"
        class="tab" :class="{ on: isOn(t) }" :aria-current="isOn(t) ? 'page' : undefined"
      >
        <UIcon :name="t.icon" class="tab-ico" />
        <span>{{ t.label }}</span>
      </NuxtLink>
    </nav>
  </div>
</template>

<style scoped>
.tabbar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 25;
  display: flex; justify-content: center; gap: 4px;
  padding: 6px 8px calc(var(--safe-bottom) + 6px);
  /* Solid: anything see-through let page text show through while scrolling. */
  background: var(--color-surface);
  border-top: 1px solid var(--line);
}
.tab {
  flex: 0 1 120px; min-width: 0; min-height: 50px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  font-size: var(--qm-text-xs); font-weight: 600; color: var(--ink-3); border-radius: var(--qm-radius-md);
}
.tab-ico { width: 25px; height: 25px; }
.tab.on { color: var(--ui-primary); }

.tabbar.compact-off { display: none; }
.sidebar { display: none; }
@media (min-width: 1024px) {
  .tabbar { display: none; }
  .shell { --tabbar: 0px; }
  .sidebar {
    display: flex; flex-direction: column; position: fixed; top: 0; bottom: 0; left: 0; z-index: 25; width: 248px;
    padding: calc(var(--safe-top) + 16px) 12px calc(var(--safe-bottom) + 16px);
    background: var(--color-surface); border-right: 1px solid var(--line);
  }
  .main { margin-left: 248px; }
}
.sb-head { display: flex; align-items: center; gap: 10px; padding: 4px 8px 18px; min-width: 0; }
.sb-mark { flex: 0 0 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: var(--ui-primary); color: var(--ui-bg); font-weight: 700; }
.sb-name { font-size: var(--text-body); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sb-name.full { white-space: normal; overflow: visible; text-overflow: unset; line-height: 1.25; }
.sb-nav { display: grid; gap: 2px; }
.sb-item {
  display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 0 12px; border-radius: var(--qm-radius-md);
  color: var(--ink-2); font-weight: 600; font-size: var(--text-body);
}
.sb-item:hover { background: var(--bg); }
.sb-item.on { background: color-mix(in srgb, var(--ui-primary) 12%, transparent); color: var(--ui-primary); }
.sb-foot { margin-top: auto; display: flex; align-items: center; gap: 6px; padding: 0 12px; font-size: var(--qm-text-xs); font-weight: 600; color: var(--ink-3); }
</style>
