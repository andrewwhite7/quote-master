<script setup lang="ts">
// Shared Time-Rail job row for Today and Jobs. Hairline-divided, 64px min
// height, 76px tabular rail, truncated customer + address · tech, optional
// revenue total, compact StatusBadge.
import type { StatusStyle } from '~/utils/status'

const props = withDefaults(defineProps<{
  to: string
  name: string
  meta?: string
  window?: string
  showTime?: boolean
  total?: string | null
  status?: StatusStyle
  selected?: boolean
}>(), {
  meta: '',
  window: '',
  showTime: true,
  total: null,
  selected: false,
})
</script>

<template>
  <NuxtLink
    :to="to"
    class="job-row"
    :class="{ selected: props.selected }"
    :aria-current="props.selected ? 'page' : undefined"
  >
    <JobTime v-if="showTime" :window="window" />
    <span class="job-row-main">
      <strong class="job-row-name">{{ name }}</strong>
      <span v-if="meta" class="job-row-meta">{{ meta }}</span>
    </span>
    <span class="job-row-trail">
      <span v-if="total" class="job-row-total tabular">{{ total }}</span>
      <slot name="trail" />
      <StatusBadge v-if="status" :status="status" size="sm" />
    </span>
  </NuxtLink>
</template>

<style scoped>
.job-row {
  display: flex; align-items: center; gap: 10px;
  min-height: 64px; padding: 12px 14px; width: 100%; min-width: 0;
  background: var(--sf-surface, var(--color-surface));
  border: 0; border-bottom: 1px solid var(--sf-border, var(--line));
  text-align: left; color: inherit;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.job-row:last-child { border-bottom: 0; }
.job-row:active { background: var(--sf-canvas, var(--bg)); }
.job-row:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: -3px; }
.job-row.selected {
  background: color-mix(in srgb, var(--ui-primary) 10%, var(--sf-surface, var(--color-surface)));
  box-shadow: inset 3px 0 0 var(--ui-primary);
}
.job-row-main { flex: 1; min-width: 0; display: grid; gap: 2px; }
.job-row-name {
  display: block; min-width: 0;
  font-size: 15px; font-weight: 600; line-height: 1.3;
  color: var(--sf-ink, var(--ink));
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.job-row-meta {
  display: block; min-width: 0;
  font-size: 13px; font-weight: 500; line-height: 1.35;
  color: var(--sf-ink-2, var(--ink-2));
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.job-row-trail {
  flex: 0 0 auto; display: grid; justify-items: end; gap: 4px;
  text-align: right; max-width: 42%;
}
.job-row-total {
  font-size: 15px; font-weight: 700; line-height: 1.2;
  color: var(--sf-ink, var(--ink));
  font-variant-numeric: tabular-nums;
}
</style>
