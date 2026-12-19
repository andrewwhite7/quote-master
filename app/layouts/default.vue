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
import { companyLabel, QA_SANDBOX_LABEL } from '~/utils/companyLabel'

const route = useRoute()
const { can, session } = useSession()
const { state, sync } = useStore()
const toast = useAppToast()
const { flushConfirmations } = useJobs()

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
const items = computed(() => navItems(can, title.value))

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
        <strong class="sb-name" :class="{ full: company === QA_SANDBOX_LABEL }">{{ company }}</strong>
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
  display: flex; justify-content: center; gap: 4px;
  max-width: 100%; box-sizing: border-box; min-width: 0;
  padding: 6px 8px calc(var(--safe-bottom) + 6px);
  /* Solid: anything see-through let page text show through while scrolling. */
  background: var(--color-surface);
  border-top: 1px solid var(--line);
}
.tab {
  /* Equal shares, allowed to shrink. max-content kept "Customers" from
     shrinking and pushed the bar a few pixels past a 375px screen. */
  flex: 1 1 0; min-width: 0; max-width: 100%; white-space: normal; text-align: center;
  min-height: 50px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  font-size: var(--qm-text-xs); font-weight: 600; color: var(--ink-3); border-radius: var(--qm-radius-md);
  line-height: 1.15; overflow-wrap: anywhere;
}
.tab-ico { width: 25px; height: 25px; }
.sb-badge { margin-left: auto; min-width: 22px; padding: 0 6px; border-radius: 11px; background: var(--red); color: #fff; font-size: 12px; font-weight: 800; line-height: 22px; text-align: center; }
.tab-ico-wrap { position: relative; display: inline-flex; }
.tab-badge { position: absolute; top: -4px; left: 15px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--red); color: #fff; font-size: 11px; font-weight: 800; line-height: 18px; text-align: center; }
.tab.on { color: var(--ui-primary); }

.tabbar.compact-off { display: none; }
.sb-toggle { display: none; }
.sidebar { display: none; }
@media (min-width: 1024px) {
  .tabbar { display: none; }
  .shell { --tabbar: 0px; }
  .sb-toggle {
    display: inline-flex; align-items: center; justify-content: center; flex: 0 0 44px;
    width: 44px; height: 44px; min-width: 44px; min-height: 44px; padding: 0;
    border: 1px solid var(--line); border-radius: var(--qm-radius-md);
    background: var(--color-surface); color: var(--ink-2);
  }
  .sb-toggle:hover { background: var(--bg); }
  .sb-toggle:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
  .sidebar {
    display: flex; flex-direction: column; position: fixed; top: 0; bottom: 0; left: 0; z-index: 25;
    width: var(--sidebar-w, var(--sidebar-open-w)); overflow: hidden;
    /* Fixed under the update banner (z-index 40). Padding, not .main, clears it. */
    padding: calc(var(--safe-top) + var(--update-h, 0px) + 16px) 12px calc(var(--safe-bottom) + 16px);
    background: var(--color-surface); border-right: 1px solid var(--line);
  }
  .main { margin-left: var(--sidebar-w, var(--sidebar-open-w)); min-width: 0; }
}
@media print {
  .main { margin-left: 0 !important; padding-top: 0 !important; }
}
.sb-head { display: flex; align-items: center; gap: 10px; padding: 4px 8px 18px; min-width: 0; }
.sb-mark { flex: 0 0 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: var(--ui-primary); color: var(--ui-bg); font-weight: 700; }
.sb-name { flex: 1; min-width: 0; font-size: var(--text-body); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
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
