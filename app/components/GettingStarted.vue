<script setup lang="ts">
// Today "Getting started" checklist (#305). Owner/admin only, onboarded orgs
// only. Milestones complete from real data; dismissal lives in company
// settings so the whole team sees it gone.
import { deriveChecklist } from '~/utils/gettingStarted'

const { state } = useStore()
const { can } = useSession()
const stripeConnect = !!useRuntimeConfig().public.stripeConnect

const list = computed(() => deriveChecklist({
  settings: state.settings,
  catalog: state.catalog,
  quotes: state.quotes,
  manage: can.manage,
  stripeConnect,
}))
const pct = computed(() => Math.round((list.value.done / list.value.total) * 100))
function dismiss() { state.settings.checklistDismissed = true }
</script>

<template>
  <section v-if="list.visible" class="gs" data-testid="getting-started" aria-labelledby="gs-h">
    <div class="gs-head">
      <h2 id="gs-h">Getting started</h2>
      <span class="muted" data-testid="gs-count">{{ list.done }} of {{ list.total }}</span>
    </div>
    <div class="gs-bar" role="progressbar" :aria-valuenow="list.done" aria-valuemin="0" :aria-valuemax="list.total" aria-label="Setup progress"><div :style="{ width: pct + '%' }" /></div>
    <ul>
      <li v-for="i in list.items" :key="i.key" :data-done="i.done" :data-testid="`gs-${i.key}`">
        <NuxtLink :to="i.to" class="gs-row">
          <UIcon :name="i.done ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="size-6" :class="i.done ? 'ok' : 'todo'" />
          <span :class="{ done: i.done }">{{ i.label }}</span>
        </NuxtLink>
      </li>
    </ul>
    <button type="button" class="gs-skip" data-testid="gs-dismiss" @click="dismiss">Skip for now</button>
  </section>
</template>

<style scoped>
.gs { margin: 0 0 18px; padding: 14px 16px 6px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 1px solid var(--line); }
.gs-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
h2 { margin: 0; font-size: var(--qm-text-lg); font-weight: 700; }
.gs-bar { height: 6px; border-radius: 99px; background: var(--navy-soft); margin: 8px 0 4px; overflow: hidden; }
.gs-bar div { height: 100%; background: var(--ui-primary); transition: width .2s; }
ul { list-style: none; margin: 0; padding: 0; }
.gs-row { display: flex; align-items: center; gap: 12px; min-height: 48px; font-weight: 600; }
.ok { color: var(--green); }
.todo { color: var(--ink-3); }
.done { color: var(--ink-3); text-decoration: line-through; }
.gs-skip { min-height: 44px; min-width: 44px; padding: 0 4px; color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 600; }
</style>
