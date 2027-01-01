<script setup lang="ts">
import { confirmationMessage } from '~/composables/useJobs'
// The app shell for top-level screens (docs/DESIGN-SYSTEM.md §5):
// phones and iPad portrait get a bottom tab bar; iPad landscape and desktop
// (≥1024px) get a sidebar. Job, quote, and customer detail also use this
// layout so the sidebar stays on desktop; they set `meta.compactTabs: false`
// to keep the phone / iPad-portrait stack (own top bar, back button, no tab
// bar). At ≥1024px, SplitView puts Jobs, Quotes, and Customers lists beside
// the selected record.
import { navItems } from '~/utils/nav'
import { homeLabel } from '~/utils/homeLabel'
import { unscheduledJobs } from '~/utils/todayHome'
import { confirmationDue } from '~/utils/jobs'
import { companyLabel } from '~/utils/companyLabel'

const route = useRoute()
const { can, session } = useSession()
const { state, sync } = useStore()
const toast = useAppToast()
const { flushConfirmations } = useJobs()
const { show: openSearch } = useCommandPalette()

// A confirmation email asked for while offline (or before the job had saved)
// goes out after the next sync, once: sending clears the request on the job.
watch(() => sync.status.lastSynced, async (at) => {
  if (!at || !state.jobs.some(confirmationDue)) return
  for (const { outcome } of await flushConfirmations()) {
    if (outcome.status === 'sent' || outcome.status === 'redirected' || outcome.status === 'skipped') toast.show(confirmationMessage(outcome))
    else if (outcome.status === 'failed') toast.show(outcome.message)
  }
})

// Same screen for every role. Techs see it as My Day in the tab bar and the sidebar.
const title = computed(() => homeLabel(session.member?.role))
const items = computed(() => navItems(can, title.value, session.member?.trade))

// Collapsed state is per device. The head script in nuxt.config sets
// data-sidebar and --sidebar-w before first paint; this reads the same key
// so the first Vue render matches. The open width is --sidebar-open-w.
const SIDEBAR_KEY = 'sf-sidebar'
const collapsed = ref(false)

function readCollapsed() {
  try { return localStorage.getItem(SIDEBAR_KEY) === 'collapsed' } catch { return false }
}

function applySidebar(next: boolean, persist: boolean) {
  collapsed.value = next
  if (!import.meta.client) return
  const root = document.documentElement
  root.dataset.sidebar = next ? 'collapsed' : 'open'
  root.style.setProperty('--sidebar-w', next ? '0px' : 'var(--sidebar-open-w)')
  if (!persist) return
  try { localStorage.setItem(SIDEBAR_KEY, next ? 'collapsed' : 'open') } catch { /* private mode */ }
}

if (import.meta.client) applySidebar(readCollapsed(), false)

function toggleSidebar() {
  applySidebar(!collapsed.value, true)
}

onMounted(() => document.documentElement.classList.add('sidebar-ready'))
onUnmounted(() => document.documentElement.classList.remove('sidebar-ready'))
const tabs = computed(() => items.value.filter((i) => i.tab))
const showCompactTabs = computed(() => route.meta.compactTabs !== false)
const isOn = (i: { match: (p: string) => boolean }) => i.match(route.path)
// Jobs tab badge: how many jobs still need a date (office roles only).
const jobsBadge = computed(() => can.manage ? unscheduledJobs(state.jobs).length : 0)
const tabbar = ref<HTMLElement>()
useBarHeight(tabbar, '--tabbar-h')
const company = computed(() => companyLabel(session.member?.orgName, state.settings.businessName))
</script>

<template>
  <div class="shell">
    <aside id="app-sidebar" class="sidebar no-print" aria-label="Main menu">
      <div class="sb-head">
        <span class="sb-mark" aria-hidden="true">{{ company.slice(0, 1).toUpperCase() || 'S' }}</span>
        <strong class="sb-name">{{ company }}</strong>
        <button
          type="button"
          class="sb-toggle no-print"
          :aria-expanded="!collapsed"
          aria-controls="app-sidebar"
          :aria-label="collapsed ? 'Show sidebar' : 'Hide sidebar'"
          @click="toggleSidebar"
        >
          <UIcon :name="collapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'" class="size-5" />
        </button>
      </div>
      <button
        type="button"
        class="sb-search no-print"
        data-testid="sidebar-search"
        :inert="collapsed"
        aria-label="Search customers, quotes, jobs"
        @click="openSearch"
      >
        <UIcon name="i-lucide-search" class="size-5 shrink-0" />
        <span class="sb-search-ph">Search</span>
        <kbd class="sb-search-kbd">⌘K</kbd>
      </button>
      <nav class="sb-nav" :inert="collapsed">
        <NuxtLink
          v-for="i in items.filter((x) => x.side)" :key="i.to" :to="i.to"
          class="sb-item" :class="{ on: isOn(i) }" :aria-current="isOn(i) ? 'page' : undefined"
        >
          <UIcon :name="i.icon" class="size-5 shrink-0" />
          <span>{{ i.label }}</span>
          <span v-if="i.to === '/jobs' && jobsBadge" class="sb-badge" data-testid="jobs-badge-side">{{ jobsBadge > 99 ? '99+' : jobsBadge }}</span>
        </NuxtLink>
      </nav>
      <div class="sb-foot" :inert="collapsed"><UIcon name="i-lucide-footprints" class="size-4" /> SquatchFlow</div>
    </aside>

    <div class="main">
      <SplitView>
        <slot />
      </SplitView>
    </div>

    <nav ref="tabbar" class="tabbar no-print" :class="{ 'compact-off': !showCompactTabs }" aria-label="Tabs">
      <NuxtLink
        v-for="t in tabs" :key="t.to" :to="t.to"
        class="tab" :class="{ on: isOn(t) }" :aria-current="isOn(t) ? 'page' : undefined"
      >
        <span class="tab-ico-wrap">
          <UIcon :name="t.icon" class="tab-ico" />
          <span v-if="t.to === '/jobs' && jobsBadge" class="tab-badge" data-testid="jobs-badge" :aria-label="`${jobsBadge} unscheduled`">{{ jobsBadge > 99 ? '99+' : jobsBadge }}</span>
        </span>
        <span>{{ t.label }}</span>
      </NuxtLink>
    </nav>
  </div>
</template>

<style scoped>
.shell, .main { min-width: 0; max-width: 100%; }
@media (min-width: 1024px) {
  .main:has(.split-view.wide) { height: calc(100dvh - var(--update-h, 0px)); overflow: hidden; }
}
.tabbar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 25;
  display: flex; justify-content: center; align-items: stretch; gap: 2px;
  max-width: 100%; box-sizing: border-box; min-width: 0;
  height: calc(56px + var(--safe-bottom));
  padding: 0 6px var(--safe-bottom);
  /* Solid: anything see-through let page text show through while scrolling. */
  background: var(--sf-surface, var(--color-surface));
  border-top: 1px solid var(--sf-border, var(--line));
}
.tab {
  /* Equal shares, allowed to shrink. max-content kept "Customers" from
     shrinking and pushed the bar a few pixels past a 375px screen. */
  position: relative;
  flex: 1 1 0; min-width: 0; max-width: 100%; white-space: normal; text-align: center;
  min-height: 44px; height: 56px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  font-size: var(--qm-text-xs); font-weight: 600; color: var(--sf-ink-2, var(--ink-2)); border-radius: 10px;
  line-height: 1.15; overflow-wrap: normal; white-space: nowrap;
  touch-action: manipulation;
}
.tab-ico { width: 22px; height: 22px; }
.sb-badge { margin-left: auto; min-width: 22px; padding: 0 6px; border-radius: 11px; background: var(--red); color: var(--color-on-error); font-size: 12px; font-weight: 800; line-height: 22px; text-align: center; white-space: nowrap; font-variant-numeric: tabular-nums; }
.tab-ico-wrap { position: relative; display: inline-flex; }
.tab-badge {
  position: absolute; top: -5px; left: 14px; min-width: 18px; height: 18px; padding: 0 5px;
  border-radius: 9px; background: var(--red); color: var(--color-on-error);
  font-size: 11px; font-weight: 800; line-height: 18px; text-align: center;
  white-space: nowrap; font-variant-numeric: tabular-nums; flex-shrink: 0;
}
@media (max-width: 340px) {
  .tab { font-size: 10px; letter-spacing: -0.01em; }
}
.tab.on { color: var(--ui-primary); }
.tab.on::before {
  content: "";
  position: absolute; top: 0; left: 50%;
  width: 28px; height: 3px; margin-left: -14px;
  border-radius: 0 0 3px 3px;
  background: var(--ui-primary);
}
.tab:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: -3px; }

.tabbar.compact-off { display: none; }
.sb-toggle { display: none; }
.sidebar { display: none; }
@media (min-width: 1024px) {
  .tabbar { display: none; }
  .shell { --tabbar: 0px; }
  .sb-toggle {
    display: inline-flex; align-items: center; justify-content: center; flex: 0 0 44px;
    width: 44px; height: 44px; min-width: 44px; min-height: 44px; padding: 0;
    border: 1px solid var(--sf-border, var(--line)); border-radius: var(--qm-radius-md);
    background: var(--sf-surface, var(--color-surface)); color: var(--sf-ink-2, var(--ink-2));
    touch-action: manipulation;
  }
  .sb-toggle:hover { background: var(--sf-canvas, var(--bg)); }
  .sb-toggle:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
  .sidebar {
    display: flex; flex-direction: column; position: fixed; top: 0; bottom: 0; left: 0; z-index: 25;
    width: var(--sidebar-w, var(--sidebar-open-w)); overflow: hidden;
    /* Fixed under the update banner (z-index 40). Padding, not .main, clears it. */
    padding: calc(var(--safe-top) + var(--update-h, 0px) + 16px) 8px calc(var(--safe-bottom) + 16px);
    background: var(--sf-surface, var(--color-surface));
    border-right: 1px solid var(--sf-border, var(--line));
  }
  .main { margin-left: var(--sidebar-w, var(--sidebar-open-w)); min-width: 0; }
}
@media print {
  .main { margin-left: 0 !important; padding-top: 0 !important; }
}
.sb-head { display: flex; align-items: center; gap: 6px; padding: 4px 0 14px; min-width: 0; }
.sb-mark { flex: 0 0 32px; height: 32px; border-radius: 8px; display: grid; place-items: center; background: var(--ui-primary); color: var(--ui-bg); font-weight: 700; }
.sb-name {
  flex: 1; min-width: 0; font-size: 15px; color: var(--ink);
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  overflow: hidden; white-space: normal; line-height: 1.25; overflow-wrap: break-word;
}
.sb-search {
  display: none;
}
.sb-nav { display: grid; gap: 2px; }
.sb-item {
  position: relative;
  display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 10px 0 12px; border-radius: 10px;
  color: var(--sf-ink-2, var(--ink-2)); font-weight: 600; font-size: 15px;
  min-width: 0; touch-action: manipulation;
}
.sb-item span:not(.sb-badge) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sb-item:hover { background: var(--sf-canvas, var(--bg)); }
.sb-item.on {
  background: color-mix(in srgb, var(--ui-primary) 10%, transparent);
  color: var(--ui-primary);
  box-shadow: inset 3px 0 0 var(--ui-primary);
}
.sb-item:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: -3px; }
.sb-foot { margin-top: auto; display: flex; align-items: center; gap: 6px; padding: 0 12px; font-size: var(--qm-text-xs); font-weight: 600; color: var(--sf-ink-3, var(--ink-3)); }
@media (min-width: 1024px) {
  .sb-search {
    display: flex; align-items: center; gap: 8px;
    width: 100%; min-height: 44px; margin: 0 0 10px; padding: 0 10px;
    border: 1px solid var(--sf-border, var(--line)); border-radius: 10px;
    background: var(--sf-canvas, var(--bg)); color: var(--sf-ink-2, var(--ink-2));
    font: inherit; font-size: 14px; font-weight: 600; text-align: left;
    touch-action: manipulation;
  }
  .sb-search-ph { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sb-search-kbd {
    display: none; flex: 0 0 auto; padding: 2px 6px; border-radius: 6px;
    border: 1px solid var(--sf-border, var(--line)); background: var(--sf-surface, var(--color-surface));
    font: inherit; font-size: 11px; font-weight: 700; color: var(--sf-ink-3, var(--ink-3));
  }
}
@media (min-width: 1024px) {
  .sb-search:hover { background: var(--sf-surface-2, var(--bg)); }
  .sb-search:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
}
@media (min-width: 1024px) and (hover: hover) and (pointer: fine) {
  .sb-search-kbd { display: inline; }
}
</style>
