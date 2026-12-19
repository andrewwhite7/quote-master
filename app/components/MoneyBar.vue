<script setup lang="ts">
// Sticky bottom bar for the one primary money action on job / invoice detail.
// The due amount sits beside the button as supporting text so the label
// ("Record payment") never wraps. Sits above the tab bar (phones) or flush
// to the bottom beside the sidebar (desktop). Its height is published as
// --actionbar-h (the same variable as the quote editor's Send / Present bar,
// which is never on screen at the same time) so toasts sit above it.
defineProps<{ label: string, amount?: string, caption?: string, icon?: string }>()
defineEmits<{ (e: 'click'): void }>()
const bar = ref<HTMLElement>()
useBarHeight(bar, '--actionbar-h')
</script>

<template>
  <div ref="bar" class="money-bar no-print" role="region" aria-label="Payment">
    <div class="money-inner">
      <div v-if="amount" class="money-text">
        <div class="money-cap">{{ caption || 'Balance due' }}</div>
        <div class="money-amt tabular" data-testid="bar-due">{{ amount }}</div>
      </div>
      <UButton color="success" size="xl" :icon="icon || 'i-lucide-banknote'" class="money-cta" @click="$emit('click')">{{ label }}</UButton>
    </div>
  </div>
</template>

<style scoped>
.money-bar {
  position: fixed; left: 0; right: 0; z-index: 24;
  bottom: var(--tabbar-h, calc(var(--safe-bottom) + var(--tabbar)));
  padding: 10px 16px calc(var(--safe-bottom) + 10px);
  background: var(--color-surface);
  border-top: 1px solid var(--line);
}
.money-inner { display: flex; align-items: center; gap: 12px; max-width: 1000px; margin: 0 auto; }
.money-text { flex: 1; min-width: 0; }
.money-cap { font-size: var(--qm-text-xs); font-weight: 600; color: var(--ink-3); }
.money-amt { font-size: var(--qm-text-xl); font-weight: 800; letter-spacing: -.02em; color: var(--ink); white-space: nowrap; }
.money-cta { flex: 0 0 auto; min-height: 48px; padding: 0 20px; white-space: nowrap; font-weight: 800; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); }
@media (max-width: 380px) { .money-cta { padding: 0 14px; } }
@media (min-width: 1024px) {
  /* Same width the sidebar publishes (--sidebar-w is 0 when it is collapsed). */
  .money-bar { left: var(--sidebar-w, var(--sidebar-open-w)); bottom: 0; }
}
/* Split view: the list pane sits between the sidebar and the detail. */
:global(html[data-split-view]) .money-bar {
  left: calc(var(--sidebar-w, var(--sidebar-open-w)) + var(--split-list-w, 380px));
}
</style>
